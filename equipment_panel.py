"""Local equipment panel. Never treat a base defence as an imported total."""
import re
from functools import lru_cache
from build_catalog import gear_catalog

LABELS={
    'Quality':'品质','Armour':'护甲','Evasion':'闪避值','Energy Shield':'能量护盾','Ward':'结界',
    'Block Chance':'格挡几率','Physical Damage':'物理伤害','Elemental Damage':'元素伤害',
    'Fire Damage':'火焰伤害','Cold Damage':'冰霜伤害','Lightning Damage':'闪电伤害','Chaos Damage':'混沌伤害',
    'Critical Hit Chance':'暴击率','Attacks per Second':'每秒攻击次数','Weapon Range':'武器范围','Spirit':'精魂',
    'Level':'等级','Str':'力量','Dex':'敏捷','Int':'智慧',
}
KEYS={label.casefold():key for key,value in LABELS.items() for label in (key,value)}
KEYS.update({'levelreq':'Level','evasion rating':'Evasion','critical strike chance':'Critical Hit Chance',
             'intelligence':'Int','dexterity':'Dex','strength':'Str','闪避':'Evasion','能量護盾':'Energy Shield',
             '暴击几率':'Critical Hit Chance','等級':'Level','品質':'Quality','護甲':'Armour','es':'Energy Shield'})
REQ=('Level','Str','Dex','Int')


def _add(dst,key,value):
    field=KEYS.get(key.strip().casefold())
    if not field:return
    value=re.sub(r'\s*\((?:augmented|已增强|已增幅)\)$','',str(value).strip(),flags=re.I)
    if field in REQ:
        if value.isdigit() and 0<int(value)<=9999:dst[field]=int(value)
    elif field=='Quality':
        if re.fullmatch(r'[+-]?\d{1,3}%?',value):dst[field]=int(value.rstrip('%'))
    elif re.fullmatch(r'[\d+%., —–\-]+',value) and len(value)<=65:dst[field]=value


def pob_stats(lines):
    result={}
    for line in lines:
        k,sep,v=line.replace('：',':').partition(':')
        if k=='Implicits':break
        if not sep:continue
        if k in ('Requires','Requirements','需求'):
            for part in re.split('[,，]',v):
                m=re.fullmatch(r'\s*(?:([\w]+)\s*:?\s*(\d+)|(\d+)\s*([^\d\s]+))\s*',part)
                if m:_add(result,m[1] or m[4],m[2] or m[3])
        else:_add(result,k,v)
    return result


def wegame_stats(eq):
    result={}
    for key in ('properties','requirements'):
        for row in eq.get(key) or []:
            if not isinstance(row,dict):continue
            vals=[str(v[0]) for v in row.get('values') or [] if isinstance(v,(list,tuple)) and v]
            if vals:_add(result,str(row.get('name','')),', '.join(vals))
    return result


@lru_cache(maxsize=1)
def _bases():
    out={}
    for b in gear_catalog()['items']:
        for field in ('name','en','slug'):
            if b.get(field):out[b['unique'],b[field].casefold()]=b
    return out


def _estimate(field,base,item,quality):
    # Simple local armour only. Imported totals always win. Skip conditional,
    # multiplicative or unusual lines rather than reporting false precision.
    if item.get('slot') not in ('Helm','BodyArmour','Gloves','Boots','Offhand','Offhand2'):return None
    zh=LABELS[field];en='Evasion Rating' if field=='Evasion' else field
    flat=inc=0
    for group in ('implicits','explicits','enchants','desecrated','rune_mods'):
        for line in item.get(group) or []:
            if re.match(r'^(Bonded|羁绊|绑定)[:：]',line,re.I):continue
            if zh not in line and field.lower() not in line.lower():continue
            m=re.fullmatch(rf'\+(\d+)\s*(?:{zh}(?:上限)?|最大{zh}|to (?:maximum )?{en})',line,re.I)
            if m:flat+=int(m[1]);continue
            m=re.fullmatch(rf'(?:该装备的)?{zh}提高\s*(\d+)%|(\d+)% increased {en}',line,re.I)
            if m:inc+=int(m[1] or m[2]);continue
            return None
    return ((base+flat)*(100+inc)*(100+quality)+5000)//10000


def panel(item,english=False):
    bases=_bases()
    unique=item.get('rarity')=='Unique'
    b=next((bases[unique,key.casefold()] for key in (item.get('db_slug'),item.get('name'),item.get('base_type_en'),item.get('base_type')) if key and (unique,key.casefold()) in bases),{})
    if unique and not b:b=bases.get((False,(item.get('base_type_en') or item.get('base_type') or '').casefold()),{})
    raw=item.get('panel_values') or {}
    props={}
    for entry in b.get('properties',[]):
        name,_,value=entry.partition(':');_add(props,name,value)
    stats=[]
    for key in LABELS:
        if key in REQ:continue
        value=raw.get(key);origin='item'
        if key=='Quality' and value is not None:value=f'{value:+d}%'
        if value is None and key in props:
            value=props[key];origin='base'
            if key in ('Armour','Evasion','Energy Shield') and 'Quality' in raw and value.isdigit() and not unique:
                total=_estimate(key,int(value),item,raw['Quality'])
                if total is not None:value=total;origin='estimate'
        if value is not None:stats.append({'label':key if english else LABELS[key],'value':value,'origin':origin})
    req=[]
    for k in REQ:
        value=raw.get(k) or b.get('req'+k)
        if value:req.append({'label':k if english else LABELS[k],'value':value,'origin':'item' if k in raw else 'base'})
    category=b.get('category','')
    if english:category={'Helm':'Helmet','Gloves':'Gloves','BodyArmour':'Body Armour','Boots':'Boots','Amulet':'Amulet','Ring':'Ring','Ring2':'Ring','Ring3':'Ring','Belt':'Belt','Weapon':'Main hand','Weapon2':'Main hand II','Offhand':'Off hand','Offhand2':'Off hand II'}.get(item.get('slot'),item.get('slot',''))
    return {'category':category,'stats':stats,'requirements':req}
