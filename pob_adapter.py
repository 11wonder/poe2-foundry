"""Optional local bridge: fixed worker path, no shell, no credentials or server-side files."""
import json
import os
from pathlib import Path
import platform
import struct
import subprocess
import sys
import threading

ROOT = Path(__file__).resolve().parent
DEFAULT_RUNTIME = ROOT / 'cache' / 'pob2-v0.26.0'
_BUNDLED_BRIDGE = ROOT / '_bridge'
WORKER = Path(os.environ.get('P2F_BRIDGE_DIR') or _BUNDLED_BRIDGE).resolve() / 'compare.py'
ENGINE = Path(os.environ.get('P2F_POB_ROOT') or DEFAULT_RUNTIME).resolve()
LIMIT = threading.BoundedSemaphore(1)


def status():
    import xml.etree.ElementTree as ET
    missing = []
    if os.name != 'nt':
        missing.append('当前桥接器需要 Windows')
    elif struct.calcsize('P') != 8 or platform.machine().lower() not in ('amd64', 'x86_64'):
        missing.append('当前桥接器需要 x64 Python')
    for f in (WORKER, WORKER.with_name('engine.py'), ENGINE/'src/HeadlessWrapper.lua',
              ENGINE/'runtime/lua51.dll', ENGINE/'runtime/lua-utf8.dll', ENGINE/'runtime/z.dll',
              ENGINE/'runtime/zlib1.dll', ENGINE/'runtime/lua/dkjson.lua',
              ENGINE/'src/TreeData/1_0/tree.lua'):
        if not f.is_file():
            missing.append(f.name)
    try:
        manifest = ET.parse(ENGINE/'manifest.xml').getroot()
        version = next((e.get('number') for e in manifest.iter() if e.get('number')), '')
    except (OSError, ET.ParseError):
        version = ''
    if version != '0.26.0':
        missing.append('需要 PoB2 v0.26.0')
    return {'available': not missing, 'version': version, 'missing': missing}


def compare(body):
    if not WORKER.is_file():
        raise ValueError('未安装本地 PoB2 桥接器。')
    if not LIMIT.acquire(blocking=False):
        raise ValueError('已有计算正在运行，请稍后再试。')
    try:
        if not status()['available']:
            raise ValueError('PoB2 引擎版本不匹配或安装不完整。')
        data = {k: body[k] for k in ('buildXml','candidateXml','revision','addedNode','gemSlot','gemId','verify') if k in body}
        cmd = [str(Path(sys.executable).with_name('python.exe')) if os.name=='nt' else sys.executable,
               '-I','-B','-X','utf8',str(WORKER)]
        env={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','TEMP','TMP')}
        env['P2F_POB_ROOT'] = str(ENGINE)
        proc = subprocess.run(cmd,input=json.dumps(data,ensure_ascii=False).encode('utf8'),
            cwd=WORKER.parent,env=env,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=35,
            creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        if proc.returncode or not proc.stdout:
            raise ValueError('本地引擎无法计算该构筑，请检查 XML、游戏版本与引擎安装。')
        return json.loads(proc.stdout)
    except subprocess.TimeoutExpired:
        raise ValueError('本地计算超时，已结束计算进程。') from None
    finally:
        LIMIT.release()
