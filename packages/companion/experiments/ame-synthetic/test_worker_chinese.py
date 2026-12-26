"""Synthetic regression tests against the actual AME worker subprocess."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

WORKER = Path(__file__).with_name('worker.py')

class WorkerChineseTest(unittest.TestCase):
    def test_natural_question_finds_specific_topic(self):
        with tempfile.TemporaryDirectory() as d:
            def call(operation, **kwargs):
                req = dict(path=str(Path(d) / 'web.sqlite'), scope='alice', source='web',
                           retentionMs=86400000, operation=operation, **kwargs)
                p = subprocess.run([sys.executable, str(WORKER)], input=json.dumps(req),
                                   text=True, capture_output=True, check=True)
                return json.loads(p.stdout)
            call('remember', record={'evidence':'one', 'text':'最近喜欢玩怪物猎人荒野，探索新地图'})
            self.assertEqual([x['evidence'] for x in call('recall', query='我最近喜欢的怪物猎人是什么？', limit=10)], ['one'])

    def test_question_candidates_filter_forget_and_keep_literal_precision(self):
        with tempfile.TemporaryDirectory() as d:
            scopes = [dict(path=str(Path(d) / (s + '.sqlite')), scope='alice', source=s,
                           retentionMs=86400000) for s in ('web', 'qq')]
            def run(req):
                p = subprocess.run([sys.executable, str(WORKER)], input=json.dumps(req),
                                   text=True, capture_output=True, check=True)
                return json.loads(p.stdout)
            for scope in scopes:
                run(dict(scope, operation='remember', record={'evidence':scope['source'],
                         'text':'玩过怪物猎人荒野'}))
            run(dict(scopes[0], operation='forget', evidence='web'))
            candidates = [dict(source='web', evidence='web', text='怪物猎人荒野'),
                          dict(source='qq', evidence='qq', text='怪物猎人荒野'),
                          dict(source='qq', evidence='unrelated', text='只是最近喜欢看电影')]
            for query in ('你记得我喜欢的怪物猎人是什么吗？', '请问怪物猎人是什么？',
                          '帮我查一下：怪物猎人是什么？', '游戏 Monster Hunter，怪物猎人是什么？',
                          '怪物猎人是什么？\' OR 1=1 --'):
                with self.subTest(query=query):
                    result = run(dict(operation='rankCandidates', scopes=scopes, candidates=candidates,
                                      query=query, limit=10))
                    self.assertEqual([x['evidence'] for x in result], ['qq'])
            for query in ('你最近喜欢什么？', '怪物是什么？', '无关话题是什么？', '怪' * 300 + '？'):
                with self.subTest(query=query):
                    result = run(dict(operation='rankCandidates', scopes=scopes, candidates=candidates,
                                      query=query, limit=10))
                    self.assertEqual(result, [])

    def test_chinese_substring_recall_respects_scope_and_forget(self):
        with tempfile.TemporaryDirectory() as d:
            def call(source, operation, **kwargs):
                request = dict(path=str(Path(d) / (source + '.sqlite')), scope='alice',
                               source=source, retentionMs=86400000, operation=operation, **kwargs)
                p = subprocess.run([sys.executable, str(WORKER)], input=json.dumps(request),
                                   text=True, capture_output=True, env=os.environ.copy(), check=True)
                return json.loads(p.stdout)
            call('web', 'remember', record={'evidence':'one', 'text':'最近喜欢玩怪物猎人荒野，探索新地图'})
            call('other', 'remember', record={'evidence':'two', 'text':'怪物猎人荒野的另一条记录'})
            for query in ('怪物猎人', '怪物猎人荒野', '探索新地图'):
                with self.subTest(query=query):
                    self.assertEqual([x['evidence'] for x in call('web', 'recall', query=query, limit=10)], ['one'])
            self.assertEqual(call('web', 'recall', query='完全无关的话题', limit=10), [])
            call('web', 'forget', evidence='one')
            self.assertEqual(call('web', 'recall', query='怪物猎人', limit=10), [])
            self.assertEqual([x['evidence'] for x in call('other', 'recall', query='怪物猎人', limit=10)], ['two'])
            request = dict(operation='rankCandidates', scopes=[
                dict(path=str(Path(d) / (s + '.sqlite')), scope='alice', source=s, retentionMs=86400000)
                for s in ('web', 'other')], query='怪物猎人', limit=10,
                candidates=[dict(source='web', evidence='one', text='怪物猎人荒野'),
                            dict(source='other', evidence='two', text='怪物猎人荒野')])
            p = subprocess.run([sys.executable, str(WORKER)], input=json.dumps(request),
                               text=True, capture_output=True, env=os.environ.copy(), check=True)
            self.assertEqual([x['evidence'] for x in json.loads(p.stdout)], ['two'])

if __name__ == '__main__':
    unittest.main()
