import tempfile
import unittest
from pathlib import Path
from adapter import SyntheticMemory, AccessDenied, Forgotten

class AdapterTest(unittest.TestCase):
    def test_scope_source_and_forget_barrier(self):
        with tempfile.TemporaryDirectory() as d:
            m = SyntheticMemory(Path(d)/'ledger.sqlite', {('alice','chat'): {'read','write','forget'}, ('bob','chat'): {'read','write'}})
            m.remember('alice','chat','msg:1','blue whale')
            m.remember('bob','chat','msg:1','blue bird')
            self.assertEqual([x['text'] for x in m.recall('alice','chat','blue')], ['blue whale'])
            with self.assertRaises(AccessDenied): m.forget('bob','chat','msg:1')
            m.forget('alice','chat','msg:1')
            self.assertEqual(m.recall('alice','chat','blue'), [])
            self.assertEqual([x['text'] for x in m.recall('bob','chat','blue')], ['blue bird'])
            with self.assertRaises(Forgotten): m.remember('alice','chat','msg:1','blue whale')
            with self.assertRaises(AccessDenied): m.recall('alice','other','blue')
            m.close()

    def test_conflict_persistence_and_unknown_evidence_tombstone(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'ledger.sqlite'
            grants = {('a','s'): {'read','write','forget'}}
            m = SyntheticMemory(path, grants)
            m.remember('a','s','e1','alpha')
            m.remember('a','s','e1','alpha')
            with self.assertRaises(ValueError): m.remember('a','s','e1','changed')
            m.forget('a','s','not-yet-seen')
            m.close()
            m = SyntheticMemory(path, grants)
            self.assertEqual(len(m.recall('a','s','alpha')), 1)
            with self.assertRaises(Forgotten): m.remember('a','s','not-yet-seen','alpha')
            m.close()

    def test_forget_races_with_repeated_writes(self):
        import threading
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'ledger.sqlite'
            grants = {('a','s'): {'read','write','forget'}}
            first = SyntheticMemory(path, grants)
            ready = threading.Event()
            def writer():
                m = SyntheticMemory(path, grants)
                ready.set()
                for _ in range(40):
                    try: m.remember('a','s','e1','alpha')
                    except Forgotten: pass
                m.close()
            thread = threading.Thread(target=writer)
            thread.start(); ready.wait()
            first.forget('a','s','e1')
            thread.join()
            self.assertEqual(first.recall('a','s','alpha'), [])
            with self.assertRaises(Forgotten): first.remember('a','s','e1','alpha')
            first.close()

if __name__ == '__main__': unittest.main()
