"""Install the pinned PoB2 headless runtime; no Git or additional Python dependencies."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import zipfile
import zlib

if __package__:
    from . import pob2_download as network
else:
    import pob2_download as network

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = Path(__file__).with_name('pob2-runtime-v026.json')
DEST = ROOT / 'cache' / 'pob2-v0.26.0'
UPSTREAM = 'PathOfBuildingCommunity/PathOfBuilding-PoE2'
PIN = '3d6df1a6600976d50131baa5698e606f31e51db5'
URL = f'https://codeload.github.com/{UPSTREAM}/zip/{PIN}'
MAX_ARCHIVE = 800 * 1024**2
BLOCK = 1024**2
SOURCES_CONFIG = ROOT / 'pob2-sources.local.json'
FIXTURE = '<PathOfBuilding2><Build level="10" className="Witch" targetVersion="0_1"/><Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" classInternalId="1" ascendClassId="0" nodes="54447"/></Tree><Items activeItemSet="1"><ItemSet id="1"/></Items><Skills/><Config/></PathOfBuilding2>'


def manifest():
    data = json.loads(MANIFEST.read_text('utf-8'))
    if data.get('version') != '0.26.0' or data.get('commit') != PIN:
        raise ValueError('版本清单不匹配。')
    return data['files']


def platform_check():
    import platform
    if os.name != 'nt' or struct.calcsize('P') != 8 or platform.machine().lower() not in ('amd64','x86_64'):
        raise ValueError('当前 PoB2 桥接器需要 Windows 和 x64 Python。其他平台仍可使用构筑编辑。')


def download(cache, verify, official_only=False):
    config = None if official_only or not SOURCES_CONFIG.exists() else SOURCES_CONFIG
    try:
        candidates = network.sources(config, URL, '0.26.0', PIN)
    except (ValueError, OSError):
        print('本机镜像配置无效，已跳过镜像，改用官方源。', file=sys.stderr, flush=True)
        candidates = network.sources(None, URL, '0.26.0', PIN)
    network.acquire(candidates, cache, verify)


@contextmanager
def reader(archive=None, source_dir=None):
    if source_dir is not None:
        source = source_dir.resolve(strict=True)
        def opened(name, size):
            path = source.joinpath(*PurePosixPath(name).parts).resolve(strict=True)
            if not path.is_relative_to(source) or not path.is_file() or path.stat().st_size != size:
                raise ValueError(f'源文件位置或大小不正确：{name}')
            return path.open('rb')
        yield opened
        return
    if archive.stat().st_size > MAX_ARCHIVE:
        raise ValueError('归档过大。')
    with zipfile.ZipFile(archive) as z:
        entries = z.infolist()
        if len(entries) > 20000:
            raise ValueError('归档文件过多。')
        roots = [e.filename.removesuffix('src/HeadlessWrapper.lua') for e in entries
                 if e.filename == 'src/HeadlessWrapper.lua' or e.filename.endswith('/src/HeadlessWrapper.lua')]
        if len(roots) != 1:
            raise ValueError('未找到唯一的 PoB2 源码目录。请使用官方 v0.26.0 Source code (zip)，不是 Portable.zip 或 Setup.exe。')
        prefix = roots[0]
        by_name = {e.filename: e for e in entries}
        if len(by_name) != len(entries):
            raise ValueError('归档含重复记录。')
        def opened(name, size):
            entry = by_name.get(prefix+name)
            if not entry or entry.is_dir() or entry.file_size != size or stat.S_ISLNK(entry.external_attr >> 16):
                raise ValueError(f'归档缺少所需文件或内容不匹配：{name}')
            return z.open(entry)
        yield opened


def verify_files(entries, opened, target=None):
    for name, (size, digest) in entries.items():
        relative = PurePosixPath(name)
        if relative.is_absolute() or '..' in relative.parts or '\\' in name or ':' in name:
            raise ValueError('清单路径无效。')
        path = target.joinpath(*relative.parts) if target else None
        if path:
            path.parent.mkdir(parents=True, exist_ok=True)
        h = hashlib.sha256()
        seen = 0
        with opened(name, size) as src:
            out = path.open('xb') if path else None
            try:
                while chunk := src.read(BLOCK):
                    seen += len(chunk)
                    if seen > size:
                        raise ValueError(f'文件大小不正确：{name}')
                    h.update(chunk)
                    if out:
                        out.write(chunk)
            finally:
                if out:
                    out.close()
        if seen != size or h.hexdigest() != digest:
            raise ValueError(f'SHA-256 校验失败：{name}')


def smoke(root):
    worker = ROOT / '_bridge' / 'compare.py'
    env = {k:v for k,v in os.environ.items() if k.upper() in {'SYSTEMROOT','WINDIR','TEMP','TMP'}}
    env['P2F_POB_ROOT'] = str(root)
    proc = subprocess.run([sys.executable, '-I', '-B', '-X', 'utf8', str(worker)],
                          input=json.dumps({'buildXml':FIXTURE,'verify':True}).encode('utf-8'),
                          stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=35,env=env)
    if proc.returncode:
        raise ValueError('本地 PoB2 进程无法启动，确认 Python 为 x64 且系统能加载 PoB2 的 DLL。')
    try:
        result = json.loads(proc.stdout)
    except (ValueError, UnicodeError) as exc:
        raise ValueError('桥接器没有返回有效的实算结果。') from exc
    life=result.get('baseline',{}).get('stats',{}).get('Life')
    if result.get('error') or result.get('version')!='0.26.0' or result.get('snapshot') is not False or not result.get('verification',{}).get('roundTrip') or type(life) not in (int,float) or life<=0:
        raise ValueError('合成角色实算或往返校验失败：'+str(result.get('error','结果不符'))[:260])
    return life


def install(dest, archive=None, source_dir=None, *, check=False, official_only=False):
    platform_check()
    entries = manifest()
    dest = dest.absolute()
    if dest.exists() or dest.is_symlink():
        if not check:
            raise ValueError(f'目标已存在，未覆盖：{dest}。可用 --check 验证，或选另一个 --dest。')
        with reader(source_dir=dest) as opened:
            verify_files(entries, opened)
        return smoke(dest)
    if check:
        raise ValueError(f'安装目录不存在：{dest}')
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.pob2-setup-', dir=dest.parent) as directory:
        stage = Path(directory)
        runtime = stage / 'runtime-ready'
        def unpack(path):
            if runtime.exists():
                shutil.rmtree(runtime)
            print('正在校验所需文件…', flush=True)
            try:
                with reader(path, source_dir) as opened:
                    verify_files(entries, opened, runtime)
            except (zipfile.BadZipFile, RuntimeError, EOFError, NotImplementedError, zlib.error) as exc:
                raise ValueError('源码 ZIP 无法读取或不完整。') from exc
        if archive is None and source_dir is None:
            download(dest.parent / 'pob2-downloads', unpack, official_only)
        else:
            unpack(archive)
        print('正在计算合成角色…', flush=True)
        life = smoke(runtime)
        # On Windows rename does not overwrite an existing destination.
        runtime.rename(dest)
    return life


def main():
    p=argparse.ArgumentParser(description=__doc__)
    src=p.add_mutually_exclusive_group()
    src.add_argument('--archive',type=Path,help='官方固定版本 Source code (zip)')
    src.add_argument('--source-dir',type=Path,help='已解压的官方源码或兼容的无界面运行目录')
    p.add_argument('--dest',type=Path,default=DEST)
    p.add_argument('--check',action='store_true',help='只验证已有安装，不写入')
    p.add_argument('--official-only',action='store_true',help='只使用官方在线源，忽略本机镜像配置')
    args=p.parse_args()
    if args.check and (args.archive or args.source_dir):p.error('--check 不接收来源参数')
    if args.official_only and (args.check or args.archive or args.source_dir):p.error('--official-only 只用于在线安装')
    try:
        life=install(args.dest,args.archive,args.source_dir,check=args.check,official_only=args.official_only)
    except (ValueError,OSError,zipfile.BadZipFile,subprocess.TimeoutExpired) as error:
        print(f'安装检查未通过：{error}',file=sys.stderr)
        if args.archive is None and args.source_dir is None and not args.check:
            print(f'也可自行下载固定版本源码 ZIP 后用 --archive 安装：\n{URL}',file=sys.stderr)
        return 1
    print(f'PoB2 v0.26.0 自检通过（合成角色生命：{life}）。\n运行时：{args.dest.absolute()}')
    print('请重启工作台，再在「离线组件」核对引擎。')
    if args.dest.absolute()!=DEST:
        print(f'自定义目录需在启动前设置 P2F_POB_ROOT={args.dest.absolute()}')
    return 0


if __name__=='__main__':
    sys.exit(main())
