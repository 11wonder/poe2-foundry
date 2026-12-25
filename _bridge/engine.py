"""Load a pinned external Windows PoB2 runtime. Run only inside a dedicated child process."""
import ctypes as ct
import os
import json
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(os.environ.get('P2F_POB_ROOT') or Path(__file__).resolve().parents[1] / 'cache' / 'pob2-v0.26.0').resolve()
FIELDS = ('Life','Mana','EnergyShield','Spirit','Armour','Evasion','TotalEHP','TotalDPS','CombinedDPS','AverageHit','Speed','HitSpeed','CritChance','CritMultiplier','FireResist','ColdResist','LightningResist','ChaosResist','Str','Dex','Int','ReqStr','ReqDex','ReqInt')
FIELDS += ('SpiritReserved','SpiritUnreserved','LifeUnreserved','ManaUnreserved','FullDPS','TotalDotDPS','EffectiveBlockChance','PhysicalDamageReduction','EvadeChance','FireResistMax','ColdResistMax','LightningResistMax','ChaosResistMax')
FIELDS += ('ExtraPoints','PassivePointsToWeaponSetPoints')
BOOT = b'''
arg = {}
package.path = '../runtime/lua/?.lua;../runtime/lua/?/init.lua;./?.lua'
package.cpath = '../runtime/?.dll'
print = function() end
io.read = function() return nil end
dofile('HeadlessWrapper.lua')
assert(build and loadBuildFromXML, tostring(__mainObject__.promptMsg))
return jit.version
'''
CALC = b'''
local xml, fields = ...
loadBuildFromXML(xml, 'Local comparison')
assert(not __mainObject__.promptMsg, tostring(__mainObject__.promptMsg))
assert(build.calcsTab and build.calcsTab.mainOutput, 'PoB2 did not produce output')
local output = build.calcsTab.mainOutput
local result = {stats={},warnings={},level=build.characterLevel,equipped={},enabled={},socketed={},nodeModes={}}
result.classId=build.spec.curClassId
result.ascendClassId=build.spec.curAscendClassId
local normal, ascend, secondary, sockets, w1, w2, w3=build.spec:CountAllocNodes()
local weaponLimit=build.maxWeaponSets or 24
result.points={used=normal-w1-w2-w3+math.max(w1,w2,w3),limit=99+weaponLimit+(output.ExtraPoints or 0),
  ascend=ascend,secondary=secondary,weapons={w1,w2,w3},weaponLimit=weaponLimit+(output.PassivePointsToWeaponSetPoints or 0)}
for nodeId,itemId in pairs(build.spec.jewels or {}) do
  if itemId~=0 then result.socketed[tostring(nodeId)]=tostring(itemId) end
end
for slot,item in pairs(build.calcsTab.mainEnv.player.itemList or {}) do
  if type(slot)=='string' and item.id then result.equipped[slot]=tostring(item.id) end
end
result.treeVersion=build.spec.treeVersion
result.group=build.mainSocketGroup
result.weaponSet=build.calcsTab.mainEnv.weaponSet
for _,msg in ipairs(build.controls.warnings.lines or {}) do
  if type(msg)=='string' and #result.warnings<12 then table.insert(result.warnings,msg:sub(1,240)) end
end
result.allocated={}
for id,n in pairs(build.spec.allocNodes) do
  result.allocated[tostring(id)]=true
  local mode=build.spec.nodes[id] and build.spec.nodes[id].allocMode
  if mode and mode>0 then result.nodeModes[tostring(id)]=mode end
end
result.gems={}
result.effects={}
for i,group in ipairs(build.skillsTab.socketGroupList) do
  local effects={}
  for j,active in ipairs(group.displaySkillList or {}) do
    local effect=active.activeEffect and active.activeEffect.grantedEffect
    if effect and active.socketGroup==group then
      table.insert(effects,{index=j,name=effect.name,id=effect.id})
    end
  end
  if #effects>0 then result.effects[tostring(i)]=effects end
  for j,gem in ipairs(group.gemList) do
    if gem.gemData then result.gems[i..':'..j]=gem.gemData.gameId end
    result.enabled[i..':'..j]=not not (group.enabled and gem.enabled)
    if gem.errMsg and #result.warnings<12 then table.insert(result.warnings,'Gem '..i..':'..j..' '..tostring(gem.errMsg)) end
  end
end
for k in fields:gmatch('%w+') do
  local v = output[k]
  if type(v)=='number' and v==v and math.abs(v)<math.huge then result.stats[k]=v end
end
local env=build.calcsTab.mainEnv
local skill=env.player.mainSkill
local effect=skill and skill.activeEffect and skill.activeEffect.grantedEffect
local selected=build.skillsTab.socketGroupList[build.mainSocketGroup]
-- PoB2 supplies an unlinked unarmed attack even for missing gems. It is not
-- evidence of damage for the requested group, even if the group number matches.
result.skillLinked=not not (selected and skill and skill.socketGroup==selected and effect)
if result.skillLinked then
  result.skill=effect.name
  result.skillId=effect.id
  result.activeEffectIndex=selected.mainActiveSkill or 1
  local minion=env.minion and env.minion.mainSkill
  local sub=minion and minion.activeEffect and minion.activeEffect.grantedEffect
  local damage=output.Minion and output.Minion.CombinedDPS
  if sub and type(damage)=='number' and damage>=0 and damage<math.huge then
    result.minion={skill=sub.name,skillId=sub.id,combinedDPS=damage}
  end
else
  for k in pairs(result.stats) do
    if k:find('DPS') and k~='FullDPS' and k~='FullDotDPS' then result.stats[k]=nil end
  end
  for _,k in ipairs({'AverageHit','Speed','HitSpeed','CritChance','CritMultiplier'}) do result.stats[k]=nil end
  if selected then table.insert(result.warnings,'Selected skill unavailable; unarmed fallback excluded.') end
end
return require('dkjson').encode(result)
'''


def clean_xml(xml):
    if not isinstance(xml,str) or len(xml.encode('utf8')) > 8*1024*1024 or '<!DOCTYPE' in xml.upper() or '<!ENTITY' in xml.upper():
        raise ValueError('Invalid build file')
    root=ET.fromstring(xml)
    build=root.find('Build')
    if root.tag!='PathOfBuilding2' or build is None or root.find('Tree/Spec') is None:
        raise ValueError('A full PoB2 document is required')
    if sum(1 for _ in root.iter())>50000 or any(n.get('treeVersion') not in ('0_1','0_2','0_3','0_4','0_5','1_0') for n in root.findall('Tree/Spec')):
        raise ValueError('Unsupported tree version or oversized build')
    for tag in ['PlayerStat','MinionStat','Buffs']:
        for node in build.findall(tag): build.remove(node)
    return ET.tostring(root,encoding='utf-8',xml_declaration=True)


class Engine:
    def __init__(self):
        os.chdir(ROOT/'src')
        self.handle=os.add_dll_directory(str(ROOT/'runtime'))
        self.lib=ct.CDLL(str(ROOT/'runtime'/'lua51.dll'))
        ptr,s,i,n=ct.c_void_p,ct.c_char_p,ct.c_int,ct.c_size_t
        for name,ret,args in [('luaL_newstate',ptr,[]),('luaL_openlibs',None,[ptr]),('luaL_loadstring',i,[ptr,s]),('lua_pushlstring',None,[ptr,s,n]),('lua_pcall',i,[ptr,i,i,i]),('lua_tolstring',s,[ptr,i,ptr]),('lua_settop',None,[ptr,i]),('lua_close',None,[ptr])]:
            fn=getattr(self.lib,name);fn.restype=ret;fn.argtypes=args
        self.state=self.lib.luaL_newstate()
        if not self.state:raise RuntimeError('LuaJIT initialization failed')
        self.lib.luaL_openlibs(self.state)
        self.lua=self.run(BOOT)

    def run(self,program,*data):
        state=self.state;lib=self.lib
        try:
            code=lib.luaL_loadstring(state,program)
            if not code:
                for value in data:lib.lua_pushlstring(state,value,len(value))
                code=lib.lua_pcall(state,len(data),1,0)
            text=(lib.lua_tolstring(state,-1,None) or b'').decode('utf8','replace')
            if code:raise RuntimeError(text[:1500])
            return text
        finally:lib.lua_settop(state,0)

    def calculate(self,xml):
        result=json.loads(self.run(CALC,clean_xml(xml),' '.join(FIELDS).encode()))
        if not result.get('stats',{}).get('Life'):raise RuntimeError('No player statistics')
        return result

    def reserialize(self):
        """For round-trip verification only. Never replace a player's original XML."""
        return self.run(b'return build:SaveDB()')

    def close(self):
        if self.state:self.lib.lua_close(self.state);self.state=None
        self.handle.close()
