"""Read-only item tooltip projection. Never persist inferred tiers as item data."""
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
import json
import re
import unicodedata

from build_catalog import gear_catalog
from build_reference import records

ASSETS = Path(__file__).resolve().parent / 'assets'
SOCKETS = {'Rune','UniqueRune','SoulCore','Idol','AbyssalEye','CongealedMist','socketable'}
CRAFTS = {'essence','perfect_essence'}
NUMBER = re.compile(r'\((\d+(?:\.\d+)?)\s*[—–−-]\s*(\d+(?:\.\d+)?)\)|(\d+(?:\.\d+)?)')


def pattern(s):
    values=[]
    def capture(m):
        values.append((float(m[1] or m[3]),float(m[2] or m[3])))
        return '#'
    s=unicodedata.normalize('NFKC',s).casefold().replace('’',"'")
    s=re.sub(r'^(?:羁绊|绑定|bonded)\s*:\s*','',s)
    key=re.sub(r'\s+','',NUMBER.sub(capture,s))
    return key,values


def _variants(line):
    for options in ('力量、敏捷或智慧','Strength, Dexterity or Intelligence'):
        if options in line:
            variants=[line.replace(options,x) for x in re.split(r'、|或|, | or ',options)]
            return [re.sub(r'^(力量|敏捷|智慧)\s+(\+.+)$',r'\2 \1',s) for s in variants]
    return [line]


@lru_cache(maxsize=1)
def index():
    bases={}
    for item in gear_catalog()['items']:
        if not item['unique']:
            for key in ('en','name','slug'):
                if item[key]:bases[item[key].casefold()]=item['modCategory']
    pictures={}
    for kind in ('crafts','runes'):
        path=ASSETS/f'affix-{kind}.json'
        if path.is_file():pictures.update(json.loads(path.read_text('utf8')))
    bones=defaultdict(list)
    for c in records('crafting/poe2_crafting.jsonl'):
        if c['category']!='亵渎':continue
        key=c['slug'].split('_')[-1]
        bones[key].append(c)
    buckets=defaultdict(list);families=defaultdict(set)
    for r,en in zip(records('poe2_mods.jsonl'),records('en/poe2_mods.jsonl')):
        source=r['source_key'];cat=r['category']
        if source not in SOCKETS|CRAFTS|{'normal','bonded','desecrated','corrupted','corruption_upgrade'}:continue
        if any(r.get(k)!=en.get(k) for k in ('category_slug','source_key','mod_family','level')):en={}
        parts=r['text'].split(' / ');other=en.get('text','').split(' / ')
        sig=tuple(pattern(x)[0] for x in parts)
        family=(cat,r['affix_type'],tuple(r['mod_family']),source,sig)
        families[family].add(r['level'])
        row={'cn':r,'en':en,'family':family,'parts':len(parts)}
        for lang,lines in [('cn',parts),('en',other)]:
            if len(lines)!=len(parts):continue
            for n,line in enumerate(lines):
                for v in _variants(line):
                    key,bounds=pattern(v)
                    if key:buckets[cat,key].append((row,n,bounds,lang))
    for rows in buckets.values():
        for row,_,_,_ in rows:
            if 'tier' not in row:
                row['tier']=1+sum(level>row['cn']['level'] for level in families[row['family']])
    return bases,buckets,pictures,bones


def _effects(row,english):
    r=row['en'] if english and row['en'] else row['cn']
    return r['text'].split(' / ')


def _source(row,english,socket_names):
    _,_,pictures,_=index()
    r=row['cn'];en=row['en'];kind=r['source_key'];name=en.get('name','')
    known=kind in SOCKETS|{'bonded'} and any(x and x.casefold() in socket_names for x in (name,r['name']))
    pic=pictures.get(name,{})
    return {'name':name if english and name else r['name'],'en':name,'type':kind,'confirmed':known,
            'icon':pic.get('icon',''),'description':pic.get('description',''),'effects':_effects(row,english),
            'level':r['level'],'category':en.get('category') if english else r['category']}


def _bones(row,english):
    r=row['cn'];group=r['category_group']
    kind='Jawbone' if '武器' in group or r['category']=='箭袋' else 'Collarbone' if group=='饰品' else 'Cranium' if group=='珠宝' else 'Rib'
    for c in index()[3][kind]:
        minimum=next((int(re.search(r'\d+',p)[0]) for p in c['properties'] if '最低词缀等级' in p and re.search(r'\d+',p)),0)
        if minimum>r['level']:continue
        yield {'type':'desecrated','name':c['name_en'] if english else c['name'],'en':c['name_en'],
               'icon':'/crafting-images/'+Path(c['image_file']).name,'effects':c['explicit_mods'],
               'description':' · '.join(c['properties']+[c['description']]).strip(' ·'),'category':c['restriction']}


def _match(lines,category,allowed,ilvl):
    # A two-line alloy competes with a single normal mod. Only claim it when
    # all its components fit separate lines of the same item and pool.
    byrow={}
    for i,line in enumerate(lines):
        key,vals=pattern(line)
        for row,n,bounds,lang in index()[1].get((category,key),()):
            r=row['cn'];source=r['source_key']
            if source not in allowed or len(vals)!=len(bounds):continue
            if source=='normal' and ilvl and r['level']>ilvl:continue
            if source=='bonded' and not re.match(r'^(羁绊|绑定|Bonded)\s*[:：]',line,re.I):continue
            if any(x!=y or not min(a,b)<=x<=max(a,b) for (x,y),(a,b) in zip(vals,bounds)):continue
            rolls=[{'value':x,'low':a,'high':b,'pct':round(100*(x-a)/(b-a))} for (x,_),(a,b) in zip(vals,bounds) if a!=b]
            choices=byrow.setdefault(id(row),(row,defaultdict(list)))[1]
            choices[n].append((i,rolls))
    found=defaultdict(list)
    for row,choices in byrow.values():
        if len(choices)!=row['parts']:continue
        if row['parts']==1:
            for i,rolls in choices[0]:found[i].append((row,rolls,None))
            continue
        taken={}
        for n in range(row['parts']):
            match=next(((i,bars) for i,bars in choices[n] if i not in taken),None)
            if not match:break
            taken[match[0]]=match[1]
        if len(taken)==row['parts']:
            for i,rolls in taken.items():found[i].append((row,rolls,min(taken)))
    return found


def details(item,english=False):
    bases=index()[0]
    cat=next((bases[x.casefold()] for x in (item.get('base_type_en'),item.get('base_type'),item.get('name')) if x and x.casefold() in bases),None)
    if not cat:return {}
    out={};names={s.casefold() for s in item.get('socketed_runes') or [] if isinstance(s,str)}
    unique=str(item.get('rarity','')).lower() in ('unique','暗金','传奇','傳奇')
    for field,allowed in [('rune_mods',SOCKETS|{'bonded'}),('desecrated',{'desecrated','normal'}),('explicits',{'normal'}|CRAFTS),('implicits',{'corrupted','corruption_upgrade'})]:
        lines=item.get(field) or []
        if not lines or (unique and field!='rune_mods') or (field=='implicits' and not item.get('corrupted')):continue
        result=[None]*len(lines)
        for i,options in _match(lines,cat,allowed,int(item.get('ilvl') or 0)).items():
            # Use the most specific complete group, not an isolated sub-line.
            best=max(x[0]['parts'] for x in options)
            opts=[x for x in options if x[0]['parts']==best]
            opts.sort(key=lambda x:x[0]['cn']['source_key']!='normal')
            row,rolls,group=opts[0];r=row['cn'];src=r['source_key']
            normal={x[0]['tier'] for x in opts if x[0]['cn']['source_key']=='normal'}
            tier='T'+str(row['tier']) if src=='normal' and len(normal)==1 else ''
            if field=='rune_mods':tier='R'
            elif field=='implicits':tier='V'
            elif src in CRAFTS:tier='C'
            elif src=='desecrated':tier='D'
            sources={}
            for opt,_,_ in opts:
                if opt['cn']['source_key'] in CRAFTS|SOCKETS|{'bonded'}:
                    source=_source(opt,english,names);sources[source['name']]=source
            choices=list(sources.values())
            if field=='rune_mods' and any(c['confirmed'] for c in choices):choices=[c for c in choices if c['confirmed']]
            if field=='desecrated':choices=list(_bones(row,english))
            label=row['en'] if english and row['en'] else r
            result[i]={'tier':tier,'rolls':rolls,'group':group,'sources':choices[:6],'level':r['level'],
                       'name':label['name'],'side':label['affix_type'],'pattern':label['text']}
        out[field]=result
    return out


def decorate(record,lang):
    # Response-only: card storage, model inputs and exports remain unchanged.
    from equipment_panel import panel
    from granted_skill import resolve
    items=(record.get('snapshot') or {}).get('items',[])
    if record.get('source_pob_code') and any('panel_values' not in it for it in items):
        # Rehydrate pre-upgrade cards from their own source, without changing disk records.
        from build_diagnosis import parse_pob_code
        try:
            original=parse_pob_code(record['source_pob_code'])['items']
            by_slot={it['slot']:it for it in original if it['slot']!='Flask'}
            for it in items:
                raw=by_slot.get(it.get('slot'))
                if raw and raw.get('name')==it.get('name') and raw.get('ilvl')==it.get('ilvl'):
                    it.setdefault('panel_values',raw['panel_values'])
        except (ValueError,KeyError,TypeError):pass
    for item in items:
        item['panel']=panel(item,lang=='en')
        item['skill_details']=[resolve(line,lang) for line in item.get('granted_skills') or []]
        try:item['affix_details']=details(item,lang=='en')
        except (ValueError,TypeError,AttributeError,KeyError,IndexError):continue
    return record
