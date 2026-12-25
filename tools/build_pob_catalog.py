"""Build a small offline display index; never copy character data into web assets."""
import json
import re
from pathlib import Path

root = Path(__file__).resolve().parents[1]
result = {}
for group, field, prefix in [('uniques', 'english_name', 'unique'), ('bases', 'name_en', 'base')]:
    out = result[group] = {}
    with (root / 'output' / group / ('poe2_' + group + '.jsonl')).open(encoding='utf-8') as lines:
        for line in lines:
            r = json.loads(line)
            key = re.sub('[^a-z0-9]', '', r.get(field, '').lower())
            if not key:
                continue
            name = Path(r.get('image_file') or '').name
            icon = '/' + prefix + '-images/' + name if name and (root/'output'/group/'images'/name).is_file() else ''
            out[key] = [r['name'], icon]
(root/'assets'/'pob-items.json').write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
print({key:len(v) for key,v in result.items()})
