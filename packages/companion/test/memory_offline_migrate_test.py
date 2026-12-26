import json, os, pty, re, select, sqlite3, subprocess, tempfile, time, unittest, hashlib, shutil
from pathlib import Path

SCRIPT=str(Path(__file__).resolve().parents[1]/'scripts/memory-offline-migrate.py')
def js(x): return json.dumps(x,ensure_ascii=False,separators=(',',':'))
class Offline(unittest.TestCase):
 def setUp(self):
  self.d=Path(tempfile.mkdtemp(prefix='migration-fixture-',dir=os.environ['TMPDIR'])); self.scope={'tenant':'test','platform':'qq','type':'private','session':'private:1','user':'1'}; self.source='qq-private-message'; self.event='onebot-message:42'; self.created=time.time()-1
  self.stem=hashlib.sha256(js([self.scope,self.source]).encode()).hexdigest(); self.src=self.d/(self.stem+'.sqlite3'); self.dst=self.d/('sqlite-fts-v1-'+self.stem+'.sqlite3')
  self.src.touch(mode=0o600); db=sqlite3.connect(self.src); db.executescript('CREATE TABLE adapter_policy(id INTEGER PRIMARY KEY,revoked INTEGER); CREATE TABLE adapter_retention(id INTEGER PRIMARY KEY,retention_ms INTEGER); CREATE TABLE adapter_forget_tombstones(evidence_hash TEXT PRIMARY KEY); CREATE TABLE memories(text TEXT,source TEXT,meta TEXT,created_at REAL,status TEXT,visibility TEXT); INSERT INTO adapter_retention VALUES(1,86400000);'); db.execute('INSERT INTO memories VALUES(?,?,?,?,?,?)',('fixture',self.source,js({'scope':self.scope,'evidence':self.event,'adapter_version':1}),self.created,'active','private')); db.commit(); db.close()
  self.proof=self.d/'proof.json'; self.writeproof()
 def writeproof(self,text='fixture'):
  self.proof.write_text(js({'scope':self.scope,'source':self.source,'event':self.event,'text':text,'created_at':self.created,'provenance':'operator reviewed synthetic export'})); self.proof.chmod(0o600)
 def tearDown(self): shutil.rmtree(self.d)
 def runcli(self,user='1',change=None):
  master,slave=pty.openpty(); p=subprocess.Popen(['/usr/bin/python3',SCRIPT,str(self.d),str(self.proof),'test',user,self.event,'--retention-ms','86400000'],stdin=slave,stdout=slave,stderr=slave,close_fds=True); os.close(slave); out=b''; end=time.time()+10; sent=False
  while time.time()<end:
   if select.select([master],[],[],.1)[0]:
    try: out+=os.read(master,65536)
    except OSError: break
    m=re.search(rb'CONFIRM ([a-f0-9]{32})',out)
    if m and not sent:
     if change: change()
     os.write(master,b'CONFIRM '+m.group(1)+b'\n'); sent=True
   if p.poll() is not None: break
  p.wait(timeout=5); os.close(master); return p.returncode,out.decode(errors='replace')
 def test_positive_and_duplicate(self):
  status,out=self.runcli(); self.assertEqual(status,0,out); self.assertIn('inserted',out)
  db=sqlite3.connect(self.dst); self.assertEqual(db.execute('SELECT evidence,text,created FROM local_entries').fetchall(),[(self.event,'fixture',self.created)]); self.assertEqual(db.execute('SELECT retention FROM local_identity').fetchone()[0],86400000); db.close()
  db=sqlite3.connect(self.d/'offline-migration-audit.sqlite3'); self.assertEqual(db.execute('SELECT status FROM attempts').fetchone()[0],'inserted'); self.assertNotIn('fixture',self.d.joinpath('offline-migration-audit.sqlite3').read_bytes().decode(errors='ignore')); db.close()
  status,out=self.runcli(); self.assertNotEqual(status,0); self.assertIn('already attempted',out)
 def test_bad_proof_and_scope(self):
  self.writeproof('forged'); status,out=self.runcli(); self.assertNotEqual(status,0); self.assertIn('disagree',out); self.assertFalse(self.dst.exists())
  self.writeproof(); status,out=self.runcli(user='2'); self.assertNotEqual(status,0); self.assertFalse(self.dst.exists())
 def test_changed_after_confirmation(self):
  status,out=self.runcli(change=lambda:self.writeproof('changed')); self.assertNotEqual(status,0); self.assertIn('files changed',out); self.assertFalse(self.dst.exists())
 def test_forget_and_audit_failure_fail_closed(self):
  db=sqlite3.connect(self.src); db.execute('INSERT INTO adapter_forget_tombstones VALUES(?)',(hashlib.sha256(self.event.encode()).hexdigest(),)); db.commit(); db.close()
  status,out=self.runcli(); self.assertNotEqual(status,0); self.assertIn('forgotten',out); self.assertFalse(self.dst.exists())
  db=sqlite3.connect(self.src); db.execute('DELETE FROM adapter_forget_tombstones'); db.commit(); db.close()
  audit=self.d/'offline-migration-audit.sqlite3'; audit.mkdir()
  status,out=self.runcli(); self.assertNotEqual(status,0); self.assertFalse(self.dst.exists())
 def test_exact_metadata_scope_cannot_cross_tenant_or_user(self):
  db=sqlite3.connect(self.src)
  wrong={**self.scope,'tenant':'other'}
  db.execute('UPDATE memories SET meta=?',(js({'scope':wrong,'evidence':self.event,'adapter_version':1}),)); db.commit(); db.close()
  status,out=self.runcli(); self.assertNotEqual(status,0); self.assertIn('disagree',out); self.assertFalse(self.dst.exists())
 def test_destination_tombstone_blocks_fresh_authorization(self):
  # Construct an existing, identity-matched target with a tombstone only.
  self.dst.touch(mode=0o600); db=sqlite3.connect(self.dst)
  db.executescript('CREATE TABLE local_identity(identity TEXT, retention INTEGER, revoked INTEGER); CREATE TABLE local_tombstones(digest TEXT PRIMARY KEY); CREATE TABLE local_entries(id TEXT, evidence TEXT, text TEXT, created REAL);')
  db.execute('INSERT INTO local_identity VALUES(?,?,0)',(json.dumps([self.scope,self.source],ensure_ascii=False,sort_keys=True,separators=(',',':')),86400000))
  db.execute('INSERT INTO local_tombstones VALUES(?)',(hashlib.sha256(self.event.encode()).hexdigest(),)); db.commit(); db.close()
  status,out=self.runcli(); self.assertNotEqual(status,0); self.assertIn('forgotten',out)
  db=sqlite3.connect(self.dst); self.assertEqual(db.execute('SELECT * FROM local_entries').fetchall(),[]); db.close()
  self.assertFalse((self.d/'offline-migration-audit.sqlite3').exists())
 def test_prior_unknown_never_replayed(self):
  status,out=self.runcli(); self.assertEqual(status,0,out)
  db=sqlite3.connect(self.d/'offline-migration-audit.sqlite3'); db.execute("UPDATE attempts SET status='attempt'"); db.commit(); db.close()
  status,out=self.runcli(); self.assertNotEqual(status,0); self.assertIn('already attempted',out)
if __name__=='__main__': unittest.main()
