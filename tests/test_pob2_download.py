import hashlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from tools import pob2_download as n

URL = 'https://mirror.example.invalid/pob2.zip'
DATA = b'0123456789'
HASH = hashlib.sha256(DATA).hexdigest()


class Response(io.BytesIO):
    def __init__(self, data, *, status=200, headers=None, url=URL):
        super().__init__(data)
        self.status = status
        self.headers = headers if headers is not None else {'Content-Length': '10', 'ETag': '"v1"'}
        self.url = url

    def geturl(self):
        return self.url


class InterruptedResponse(Response):
    def __init__(self, data, *, headers):
        super().__init__(data, headers=headers)
        self.reads = 0

    def read1(self, size):
        self.reads += 1
        if self.reads > 1:
            raise OSError('synthetic interrupt')
        return super().read1(size)


class Opener:
    def __init__(self, *responses):
        self.responses = iter(responses)
        self.requests = []

    def open(self, req, timeout):
        self.requests.append(req)
        result=next(self.responses)
        if isinstance(result,Exception):raise result
        return result


class DownloadTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.cache = Path(temp.name)
        self.source = n.Source('Test mirror', URL, HASH, len(DATA))

    def partial(self):
        opener = Opener(Response(DATA[:4]))
        with self.assertRaises(OSError):
            n.fetch(self.source, self.cache, opener=opener)
        self.assertEqual(next(self.cache.glob('*.part')).read_bytes(), DATA[:4])

    def resume_response(self, value='bytes 4-9/10', etag='"v1"'):
        return Response(DATA[4:], status=206, headers={'Content-Length': '6', 'Content-Range': value, 'ETag': etag})

    def unknown_source(self):
        return n.Source('Unknown length', URL, '', 0)

    def unknown_partial(self, source, *, etag='"v1"'):
        headers = {'ETag': etag} if etag else {}
        with self.assertRaises(OSError):
            n.fetch(source, self.cache, opener=Opener(InterruptedResponse(DATA[:4], headers=headers)))

    def unknown_resume(self, value='bytes 4-9/10', etag='"v1"'):
        return Response(DATA[4:], status=206, headers={'Content-Range': value, 'ETag': etag})

    def test_unknown_length_strong_etag_partial_is_retained_and_resumes(self):
        source = self.unknown_source()
        self.unknown_partial(source)
        part = next(self.cache.glob('*.part'))
        meta = next(self.cache.glob('*.json'))
        self.assertEqual(part.read_bytes(), DATA[:4])
        self.assertEqual(json.loads(meta.read_text()), {'etag': '"v1"', 'size': None})

        opener = Opener(self.unknown_resume())
        part, _ = n.fetch(source, self.cache, opener=opener)
        self.assertEqual(opener.requests[0].get_header('Range'), 'bytes=4-')
        self.assertEqual(opener.requests[0].get_header('If-range'), '"v1"')
        self.assertEqual(part.read_bytes(), DATA)

    def test_unknown_length_wrong_range_or_different_etag_is_rejected(self):
        for kwargs in ({'value': 'bytes 3-9/10'}, {'etag': '"v2"'}):
            with self.subTest(kwargs=kwargs):
                for path in self.cache.iterdir():
                    path.unlink()
                source = self.unknown_source()
                self.unknown_partial(source)
                with self.assertRaises(n.Rejected):
                    n.fetch(source, self.cache, opener=Opener(self.unknown_resume(**kwargs)))
                self.assertFalse(list(self.cache.glob('*.part')))
                self.assertFalse(list(self.cache.glob('*.json')))

    def test_unknown_length_full_200_response_replaces_partial(self):
        source = self.unknown_source()
        self.unknown_partial(source)
        opener = Opener(Response(DATA, headers={'ETag': '"v1"'}))
        part, _ = n.fetch(source, self.cache, opener=opener)
        self.assertEqual(opener.requests[0].get_header('Range'), 'bytes=4-')
        self.assertEqual(opener.requests[0].get_header('If-range'), '"v1"')
        self.assertEqual(part.read_bytes(), DATA)

    def test_unknown_length_without_etag_does_not_retain_partial(self):
        source = self.unknown_source()
        self.unknown_partial(source, etag='')
        self.assertFalse(list(self.cache.glob('*.part')))
        self.assertFalse(list(self.cache.glob('*.json')))

    def test_interrupted_transfer_resumes_only_matching_entity(self):
        self.partial()
        opener = Opener(self.resume_response())
        part, _ = n.fetch(self.source, self.cache, opener=opener)
        self.assertEqual(opener.requests[0].get_header('Range'), 'bytes=4-')
        self.assertEqual(opener.requests[0].get_header('If-range'), '"v1"')
        self.assertEqual(part.read_bytes(), DATA)

    def test_full_response_replaces_partial(self):
        self.partial()
        opener = Opener(Response(DATA))
        part, _ = n.fetch(self.source, self.cache, opener=opener)
        self.assertEqual(part.read_bytes(), DATA)

    def test_rejected_range_retries_once_without_range(self):
        self.partial()
        error=HTTPError(URL,501,'Unsupported range',{},io.BytesIO(b''))
        self.addCleanup(error.close)
        opener=Opener(error,Response(DATA))
        part,_=n.fetch(self.source,self.cache,opener=opener)
        self.assertEqual(opener.requests[0].get_header('Range'),'bytes=4-')
        self.assertIsNone(opener.requests[1].get_header('Range'))
        self.assertEqual(part.read_bytes(),DATA)

    def test_nonmatching_range_or_etag_clears_unsafe_partial(self):
        for kwargs in ({'value': 'bytes 3-9/10'}, {'etag': '"v2"'}):
            self.partial()
            with self.assertRaises(n.Rejected):
                n.fetch(self.source, self.cache, opener=Opener(self.resume_response(**kwargs)))
            self.assertFalse(list(self.cache.glob('*.part')))
            self.assertFalse(list(self.cache.glob('*.json')))

    def test_wrong_hash_does_not_reach_archive_parser(self):
        with self.assertRaisesRegex(n.Rejected, 'SHA-256'):
            n.fetch(self.source, self.cache, opener=Opener(Response(b'x'*10)))
        self.assertFalse(list(self.cache.glob('*.part')))

    def test_weak_etag_does_not_retain_partial(self):
        with self.assertRaises(OSError):
            n.fetch(self.source, self.cache, opener=Opener(Response(DATA[:4], headers={'Content-Length':'10','ETag':'W/"v1"'})))
        self.assertFalse(list(self.cache.glob('*.part')))

    def test_altered_or_oversized_response_is_not_reusable(self):
        for response in (
            Response(DATA,headers={'Content-Length':'11','ETag':'"v1"'}),
            Response(DATA+b'x'),
            Response(DATA,headers={'Content-Length':'10','Content-Encoding':'gzip'}),
            Response(DATA,url='http://mirror.example.invalid/pob2.zip'),
        ):
            with self.subTest(headers=response.headers,url=response.url),self.assertRaises(ValueError):
                n.fetch(self.source,self.cache,opener=Opener(response))
            self.assertFalse(list(self.cache.glob('*.part')))

    def test_outstanding_lock_is_not_removed_by_second_installer(self):
        lock=self.cache/'download.lock'
        lock.write_text('another installer')
        with patch.object(n,'fetch',side_effect=AssertionError('must not start')):
            with self.assertRaisesRegex(ValueError,'已有下载任务'):
                n.acquire([self.source],self.cache,lambda _: None)
        self.assertEqual(lock.read_text(),'another installer')

    def test_failed_mirror_validation_falls_back_and_unlocks(self):
        official = n.Source('Official','https://github.example.invalid/pinned.zip')
        part = self.cache / 'mock.part'
        metadata = self.cache / 'mock.json'
        calls = []
        def download(source, cache):
            calls.append(source)
            part.write_bytes(b'bad' if source==self.source else DATA)
            return part,metadata
        def verify(path):
            if path.read_bytes() != DATA:
                raise ValueError('invalid archive')
        with patch.object(n, 'fetch', side_effect=download):
            n.acquire([self.source, official],self.cache,verify)
        self.assertEqual(calls,[self.source,official])
        self.assertFalse((self.cache/'download.lock').exists())
        self.assertFalse(part.exists())

    def test_source_configuration_order_and_identity(self):
        config = self.cache/'mirrors.json'
        cfg = {'version':'0.26.0','commit':'pinned','mirrors':[self.source._asdict()]}
        official = 'https://github.example.invalid/pinned.zip'
        config.write_text(json.dumps(cfg))
        self.assertEqual(n.sources(config, official, '0.26.0','pinned'),[self.source,n.Source('GitHub 官方源',official)])
        with self.assertRaises(ValueError):
            n.sources(config, official, '0.26.0','other')
        cfg['mirrors'][0]['url']='http://mirror.example.invalid/pob2.zip'
        config.write_text(json.dumps(cfg))
        with self.assertRaises(ValueError):
            n.sources(config, official, '0.26.0','pinned')

    def test_slow_download_reports_every_three_seconds_with_known_percentage(self):
        clock=[0.0]
        class SlowResponse(Response):
            def __init__(self):
                super().__init__(DATA)
                self.chunks=[DATA[i:i+1] for i in range(len(DATA))]
            def read1(self, size):
                clock[0]+=1
                return self.chunks.pop(0) if self.chunks else b''
        with patch.object(n.time,'monotonic',side_effect=lambda:clock[0]),patch('builtins.print') as output:
            part,_=n.fetch(self.source,self.cache,opener=Opener(SlowResponse()))
        messages=[call.args[0] for call in output.call_args_list]
        self.assertEqual(part.read_bytes(),DATA)
        self.assertTrue(any('30.0%' in message for message in messages))
        self.assertTrue(any('60.0%' in message for message in messages))
        self.assertTrue(any('90.0%' in message for message in messages))
        self.assertTrue(all(' / 0.0 MiB (' in message for message in messages))

    def test_unknown_total_never_prints_a_percentage_or_denominator(self):
        clock=[0.0]
        class SlowResponse(Response):
            def __init__(self):
                super().__init__(DATA,headers={'ETag':'"v1"'})
                self.chunks=[DATA[i:i+1] for i in range(len(DATA))]
            def read1(self, size):
                clock[0]+=1
                return self.chunks.pop(0) if self.chunks else b''
        source=n.Source('Unknown total',URL,'',0)
        with patch.object(n.time,'monotonic',side_effect=lambda:clock[0]),patch('builtins.print') as output:
            part,_=n.fetch(source,self.cache,opener=Opener(SlowResponse()))
        messages=[call.args[0] for call in output.call_args_list]
        self.assertEqual(part.read_bytes(),DATA)
        self.assertTrue(messages)
        self.assertTrue(all(message.startswith('已下载 ') for message in messages))
        self.assertTrue(all('%' not in message and ' / ' not in message for message in messages))

    def test_progress_also_reports_at_the_byte_threshold_without_clock_advance(self):
        data=b'12345678'
        source=n.Source('Byte threshold',URL,hashlib.sha256(data).hexdigest(),len(data))
        class ChunkResponse(Response):
            def __init__(self):
                super().__init__(data,headers={'Content-Length':'8','ETag':'"v1"'})
                self.chunks=[data[:4],data[4:]]
            def read1(self, size):
                return self.chunks.pop(0) if self.chunks else b''
        with patch.object(n,'PROGRESS_BYTES',4),patch.object(n.time,'monotonic',return_value=1.0),patch('builtins.print') as output:
            part,_=n.fetch(source,self.cache,opener=Opener(ChunkResponse()))
        self.assertEqual(part.read_bytes(),data)
        self.assertEqual(output.call_count,2)
        self.assertIn('50.0%',output.call_args_list[0].args[0])
        self.assertIn('100.0%',output.call_args_list[1].args[0])
