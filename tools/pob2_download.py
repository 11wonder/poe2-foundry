"""Bounded, resumable downloads from local release configuration or the pinned upstream."""
from __future__ import annotations

import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import sys
import time
from typing import NamedTuple
from urllib import error, parse, request

BLOCK = 1024**2
MAX_ARCHIVE = 800 * BLOCK
PROGRESS_BYTES = 32 * BLOCK
PROGRESS_SECONDS = 3


class Source(NamedTuple):
    name: str
    url: str
    sha256: str = ''
    size: int = 0


class Rejected(ValueError):
    """Bytes or response metadata are unsafe to reuse."""


def https_url(value):
    if not isinstance(value, str) or not value or len(value) > 2048 or any(c.isspace() or ord(c) < 32 for c in value):
        raise ValueError('下载地址格式无效。')
    p = parse.urlsplit(value)
    if p.scheme != 'https' or not p.hostname or p.username or p.password or p.fragment or '\\' in value:
        raise ValueError('下载源必须使用无凭证的 HTTPS 地址。')
    return value


class HTTPSRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return super().redirect_request(req, fp, code, msg, headers, https_url(newurl))


def sources(config, official, version, commit):
    """No remote configuration, automatic geo lookup, or arbitrary URL flags."""
    if config is None:
        return [Source('GitHub 官方源', official)]
    with config.open('rb') as handle:
        raw = handle.read(32769)
    if len(raw) > 32768:
        raise ValueError('下载源配置过大。')
    data = json.loads(raw)
    if not isinstance(data, dict) or data.get('version') != version or data.get('commit') != commit:
        raise ValueError('镜像配置不适用于当前固定引擎版本。')
    mirrors = data.get('mirrors')
    if not isinstance(mirrors, list) or len(mirrors) > 5:
        raise ValueError('最多配置五个已授权镜像。')
    out, seen = [], {official}
    for entry in mirrors:
        if not isinstance(entry, dict):
            raise ValueError('镜像记录无效。')
        name, url, digest, size = (entry.get(k) for k in ('name','url','sha256','size'))
        if not isinstance(name, str) or not name.strip() or len(name) > 60 or not name.isprintable():
            raise ValueError('镜像名称无效。')
        https_url(url)
        if url in seen or not isinstance(digest, str) or not re.fullmatch(r'[0-9a-f]{64}', digest) or type(size) is not int or not 0<size<=MAX_ARCHIVE:
            raise ValueError('镜像须配置唯一 HTTPS URL、归档字节数及小写 SHA-256。')
        out.append(Source(name,url,digest,size));seen.add(url)
    return [*out,Source('GitHub 官方源',official)]


def _integer(value, label):
    if not isinstance(value,str) or not re.fullmatch(r'[0-9]{1,12}', value):
        raise Rejected(f'{label} 无效。')
    return int(value)


def _strong_etag(value):
    return value if isinstance(value,str) and len(value)<=200 and re.fullmatch(r'"[\x21\x23-\x7e]*"', value) else ''


def _remove(part, meta):
    part.unlink(missing_ok=True);meta.unlink(missing_ok=True)


def _write_meta(meta, etag, size):
    pending = meta.with_suffix('.new')
    pending.write_text(json.dumps({'etag':etag,'size':size}), encoding='utf-8')
    pending.replace(meta)


def _complete(part, source):
    if not source.sha256:
        return
    if part.stat().st_size != source.size:
        raise Rejected('归档长度与发布清单不符。')
    h=hashlib.sha256()
    with part.open('rb') as f:
        for block in iter(lambda:f.read(BLOCK),b''):
            h.update(block)
    if h.hexdigest()!=source.sha256:
        raise Rejected('归档 SHA-256 与发布清单不符。')


def fetch(source, cache, *, opener=None, timeout=90, deadline_seconds=7200):
    """Download to source-specific partials; caller must still verify each engine file."""
    cache.mkdir(parents=True,exist_ok=True)
    key=hashlib.sha256(json.dumps(source).encode()).hexdigest()
    part,meta=cache/(key+'.part'),cache/(key+'.json')
    state={}
    if part.is_file() and meta.is_file():
        try:
            with meta.open('rb') as f:
                state=json.loads(f.read(2048))
            if not isinstance(state,dict):state={}
        except (ValueError,OSError):pass
    offset=part.stat().st_size if part.is_file() else 0
    etag,total=(_strong_etag(state.get('etag')),state.get('size'))
    # Chunked official archives sometimes omit Content-Length. A strong ETag
    # allows an If-Range probe, never appending until a complete range is proven.
    known=type(total) is int and 0<offset<=total<=MAX_ARCHIVE
    unknown=total is None and not source.size and 0<offset<MAX_ARCHIVE
    if not etag or not (known or unknown) or (source.size and total!=source.size):
        _remove(part,meta);offset=0
    if offset and offset==total:
        try:_complete(part,source);return part,meta
        except Rejected:
            _remove(part,meta);raise
    headers={'User-Agent':'PoE2Foundry-Installer','Accept-Encoding':'identity'}
    if offset:
        headers.update({'Range':f'bytes={offset}-','If-Range':etag})
        print(f'从 {offset // BLOCK} MiB 续传。',flush=True)
    opener=opener or request.build_opener(HTTPSRedirect())
    deadline=time.monotonic()+deadline_seconds
    try:
        with opener.open(request.Request(https_url(source.url),headers=headers),timeout=timeout) as response:
            https_url(response.geturl())
            rh=response.headers
            if rh.get('Content-Encoding','identity').lower()!='identity':raise Rejected('归档响应不应再次压缩。')
            length=_integer(rh.get('Content-Length'),'Content-Length') if rh.get('Content-Length') is not None else None
            received_etag=_strong_etag(rh.get('ETag'))
            if response.status==206:
                match=re.fullmatch(r'bytes ([0-9]{1,12})-([0-9]{1,12})/([0-9]{1,12})',rh.get('Content-Range',''))
                if not offset or not match:raise Rejected('服务器返回了意外的部分响应。')
                start,end,size=map(int,match.groups())
                if start!=offset or end!=size-1 or not start<size<=MAX_ARCHIVE or (total is not None and size!=total) or received_etag!=etag or (length is not None and length!=size-start):
                    raise Rejected('续传范围或版本标识发生变化。')
                total=size
            elif response.status==200:
                # Server ignored Range or entity changed. Never append a full response.
                _remove(part,meta);offset=0;total=length
            else:raise Rejected('未知的下载响应。')
            if total is not None and not 0<total<=MAX_ARCHIVE:raise Rejected('归档长度超出限制。')
            if source.size and total!=source.size:raise Rejected('归档长度与发布清单不符。')
            resumable=bool(received_etag)
            if resumable:_write_meta(meta,received_etag,total)
            received=reported=offset
            last_report=time.monotonic()
            with part.open('ab' if offset else 'xb') as out:
                while True:
                    if time.monotonic()>deadline:raise TimeoutError('超过下载时间限制。')
                    # read1 avoids blocking for a full MiB when a peer trickles bytes.
                    chunk=response.read1(BLOCK)
                    if not chunk:break
                    received+=len(chunk)
                    if received>MAX_ARCHIVE or (total is not None and received>total):raise Rejected('归档超出声明大小。')
                    out.write(chunk)
                    now=time.monotonic()
                    if received-reported>=PROGRESS_BYTES or now-last_report>=PROGRESS_SECONDS:
                        reported=received;last_report=now
                        if total is None:print(f'已下载 {received/BLOCK:.1f} MiB',flush=True)
                        else:print(f'已下载 {received/BLOCK:.1f} / {total/BLOCK:.1f} MiB ({received/total:.1%})',flush=True)
            if total is not None and received!=total:raise OSError('下载中断，未收到完整归档。')
            _complete(part,source)
            return part,meta
    except Rejected:
        _remove(part,meta);raise
    except error.HTTPError as exc:
        if offset and exc.code in (400,405,412,416,501):
            # Some CDNs reject Range outright rather than returning a fresh 200.
            exc.close()
            _remove(part,meta)
            print('服务器拒绝续传，改为本次从头下载。',flush=True)
            return fetch(source,cache,opener=opener,timeout=timeout,
                         deadline_seconds=max(1,deadline-time.monotonic()))
        raise
    except (OSError,http.client.HTTPException,KeyboardInterrupt):
        if not meta.is_file():part.unlink(missing_ok=True)
        raise


def acquire(candidates, cache, verify):
    """Try sources in order under an exclusive local cache lock."""
    cache.mkdir(parents=True,exist_ok=True)
    lock=cache/'download.lock'
    try:
        handle=lock.open('x',encoding='ascii')
    except FileExistsError as exc:
        raise ValueError('已有下载任务。若上次被强制关闭，确认没有安装进程后再删除下载缓存的 download.lock。') from exc
    try:
        with handle:handle.write(str(os.getpid()))
        for source in candidates:
            print(f'正在尝试：{source.name}',flush=True)
            try:
                part,meta=fetch(source,cache)
                try:verify(part)
                finally:_remove(part,meta)
                return
            except (OSError,ValueError,http.client.HTTPException) as exc:
                # Don't print signed redirect URLs or headers.
                reason=f'HTTP {exc.code}' if isinstance(exc,error.HTTPError) else type(exc).__name__
                if isinstance(exc,TimeoutError):
                    reason='超过下载时间限制' if str(exc)=='超过下载时间限制。' else '连接或读取超时'
                print(f'{source.name} 未通过下载或校验（{reason}）。',file=sys.stderr,flush=True)
        raise ValueError('所有在线下载源不可用。请使用 --archive 选择本地源码 ZIP，可在安全条件下重新运行以续传。')
    finally:
        lock.unlink(missing_ok=True)
