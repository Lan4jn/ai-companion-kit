"""Experimental AME worker. Caller authenticates and authorizes every request."""
import fcntl, hashlib, json, os, re, sqlite3, stat, sys, time, uuid
from urllib.parse import quote
from agent_memory.models import MemoryItem, MemoryType
from agent_memory.storage.sqlite_backend import SQLiteBackend

os.umask(0o077)
r = json.load(sys.stdin)
op = r['operation']
items = r['scopes'] if op in ('rankCandidates', 'filterCandidates') else [r]
locks = []
dbs = {}
def digest(x): return hashlib.sha256(x.encode()).hexdigest()
def question_fragments(query):
    # Conservative question scaffolding, not a dictionary or semantic inference.
    # Require a question marker and a >=4 Han character contiguous literal.
    if len(query) > 256 or not re.search(r'[?？]|什么|哪些|哪部|哪个|多少|怎么|如何|吗|呢', query):
        return []
    parts = re.split(r'什么|哪些|哪部|哪个|多少|怎么|如何|请问|最近|喜欢|记得|知道|关于|我们|你|我|的|是|吗|呢|[\W_]+', query)
    return list(dict.fromkeys(p for p in parts if re.fullmatch(r'[\u3400-\u4dbf\u4e00-\u9fff]{4,32}', p)))[:8]

def ranked(records, query, limit):
    # Avoid unbounded FTS parser inputs and huge repeated substring scans.
    if len(query) > 256:
        return []
    engine = SQLiteBackend(':memory:', prefer_sqlite_vec=False)
    try:
        originals = {}
        for record in records:
            mid = uuid.uuid4().hex
            originals[mid] = record
            engine.add_memory(MemoryItem(id=mid, content=record['text'], memory_type=MemoryType.EPISODIC, embedding=[], source_id=record['source']))
        # FTS5 unicode61 treats an unspaced Han sequence as one token, so a
        # title inside a sentence cannot match. Add exact Han-span matches only
        # from the already authorized, non-forgotten candidate set.
        spans = re.findall(r'[\u3400-\u4dbf\u4e00-\u9fff]{2,}', query)
        exact = [record for record in records if any(span in record['text'] for span in spans)]
        matches = [originals[item.id] for item, _ in engine.search_full_text(query, limit)]
        fragments = question_fragments(query)
        partial = [record for record in records if any(part in record['text'] for part in fragments)]
        seen = {id(record) for record in exact}
        ordered = exact + [record for record in matches if id(record) not in seen]
        seen.update(id(record) for record in matches)
        return (ordered + [record for record in partial if id(record) not in seen])[:limit]
    finally: engine.close()

def connect(item):
    path = item['path']
    lock = os.open(path + '.lock', (os.O_RDONLY if op == 'privateHistory' else os.O_CREAT | os.O_RDWR) | os.O_NOFOLLOW, 0o600)
    st = os.fstat(lock)
    if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077 or st.st_nlink != 1: raise ValueError('unsafe lock')
    fcntl.flock(lock, fcntl.LOCK_SH if op == 'privateHistory' else fcntl.LOCK_EX)
    locks.append(lock)
    if os.path.lexists(path + '.revoked') and op != 'revoke': raise ValueError('revoked')
    if op == 'privateHistory':
        if os.path.lexists(path + '-wal') and not os.path.isfile(path + '-shm'): raise ValueError('WAL unavailable')
        suffix = '?mode=ro' if os.path.lexists(path + '-wal') else '?mode=ro&immutable=1'
        db = sqlite3.connect('file:' + quote(path, safe='/') + suffix, uri=True)
    else:
        db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    tables = {x[0] for x in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
    if tables and 'ame_identity' not in tables: raise ValueError('incompatible database; no migration')
    identity = json.dumps([item['scope'], item['source']], ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    if not tables:
        if op == 'privateHistory': raise ValueError('uninitialized database')
        db.executescript('''CREATE TABLE ame_identity (identity TEXT NOT NULL, retention INTEGER NOT NULL, revoked INTEGER NOT NULL);
        CREATE TABLE ame_entries (id TEXT PRIMARY KEY, evidence TEXT UNIQUE NOT NULL, text TEXT NOT NULL, created REAL NOT NULL);
        CREATE TABLE ame_tombstones (digest TEXT PRIMARY KEY);
        CREATE TABLE ame_turns (turn_hash TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, body TEXT);
        CREATE TABLE ame_events (event_hash TEXT PRIMARY KEY, turn_hash TEXT NOT NULL);''')
        db.execute('INSERT INTO ame_identity VALUES (?,?,0)',(identity,item['retentionMs']))
        db.commit()
    row = db.execute('SELECT * FROM ame_identity').fetchall()
    if len(row)!=1 or row[0]['identity'] != identity or row[0]['revoked']: raise ValueError('identity mismatch or revoked')
    if op != 'privateHistory':
        db.execute('PRAGMA secure_delete=ON')
        db.execute('UPDATE ame_identity SET retention=MIN(retention,?)',(item['retentionMs'],))
        db.commit()
    return db

def forgotten(db, evidence): return bool(db.execute('SELECT 1 FROM ame_tombstones WHERE digest=?',(digest(evidence),)).fetchone())
def records(db, item):
    retention = min(item['retentionMs'], db.execute('SELECT retention FROM ame_identity').fetchone()[0])
    return [{'id':row['id'], 'text':row['text'], 'source':item['source'], 'evidence':row['evidence'], 'created_at':row['created']} for row in db.execute('SELECT * FROM ame_entries WHERE created>? ORDER BY created DESC,rowid DESC',(time.time()-retention/1000,)) if not forgotten(db,row['evidence'])]

try:
    for item in items: dbs[item['source']] = connect(item)
    if op in ('rankCandidates','filterCandidates'):
        candidates = [x for x in r['candidates'] if not forgotten(dbs[x['source']],x['evidence'])]
        if op == 'filterCandidates': result = [i for i,x in enumerate(r['candidates']) if not forgotten(dbs[x['source']],x['evidence'])]
        else: result = ranked(candidates,r['query'],r['limit'])
    else:
        db=dbs[r['source']]
        if op == 'remember':
            rec=r['record']; ev=rec['evidence']
            if forgotten(db,ev): raise ValueError('forgotten')
            old=db.execute('SELECT * FROM ame_entries WHERE evidence=?',(ev,)).fetchone()
            if old and old['text'] != rec['text']: raise ValueError('conflict')
            result=old['id'] if old else uuid.uuid4().hex
            if not old: db.execute('INSERT INTO ame_entries VALUES (?,?,?,?)',(result,ev,rec['text'],time.time()))
        elif op == 'recall': result=ranked(records(db,r),r['query'],r['limit'])
        elif op == 'privateHistory':
            import re
            result=list(reversed([{'text':x['text'],'source':x['source'],'evidence':x['evidence'],'created_at':x['created_at']} for x in records(db,r) if re.fullmatch(r'onebot-message:(?:0|-?[1-9][0-9]*)',x['evidence'])][:r['limit']]))
        elif op == 'cleanup':
            retention=db.execute('SELECT retention FROM ame_identity').fetchone()[0]
            result=db.execute('DELETE FROM ame_entries WHERE created<=?',(time.time()-retention/1000,)).rowcount
        elif op == 'commitChatHistory':
            turn=r['turn']; th=digest(turn['turnId']); hashes=[digest(e) for e in turn['events']]
            body=json.dumps(turn,ensure_ascii=False,separators=(',',':')); ph=digest(body)
            old=db.execute('SELECT * FROM ame_turns WHERE turn_hash=?',(th,)).fetchone()
            if any(forgotten(db,e) for e in turn['events']) or (old and old['body'] is None): result='forgotten'
            elif old:
                if old['payload_hash'] != ph: raise ValueError('turn conflict')
                result='duplicate'
            else:
                db.execute('INSERT INTO ame_turns VALUES (?,?,?)',(th,ph,body))
                db.executemany('INSERT INTO ame_events VALUES (?,?)',[(h,th) for h in hashes]); result='inserted'
        elif op == 'chatHistory': result=[json.loads(row[0]) for row in reversed(db.execute('SELECT body FROM ame_turns WHERE body IS NOT NULL ORDER BY rowid DESC LIMIT ?',(r['limit'],)).fetchall())]
        elif op == 'forget':
            db.execute('BEGIN IMMEDIATE')
            h=digest(r['evidence'])
            if r.get('exactSingle'):
                linked=db.execute('SELECT turn_hash FROM ame_events WHERE event_hash=?',(h,)).fetchall()
                if linked:
                    count=db.execute('SELECT COUNT(*) FROM ame_events WHERE turn_hash=?',(linked[0][0],)).fetchone()[0]
                    if len(linked)!=1 or count!=1: raise ValueError('ambiguous merged turn')
                entries=db.execute('SELECT COUNT(*) FROM ame_entries WHERE evidence=?',(r['evidence'],)).fetchone()[0]
                turns=db.execute('SELECT COUNT(*) FROM ame_turns WHERE body IS NOT NULL AND turn_hash IN (SELECT turn_hash FROM ame_events WHERE event_hash=?)',(h,)).fetchone()[0]
                if entries+turns!=1: raise ValueError('missing or ambiguous exact target')
            db.execute('INSERT OR IGNORE INTO ame_tombstones VALUES (?)',(h,))
            db.execute('UPDATE ame_turns SET body=NULL WHERE turn_hash IN (SELECT turn_hash FROM ame_events WHERE event_hash=?)',(h,))
            result=db.execute('DELETE FROM ame_entries WHERE evidence=?',(r['evidence'],)).rowcount
        elif op == 'revoke':
            fd=os.open(r['path']+'.revoked',os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
            try:
                st=os.fstat(fd)
                if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or st.st_mode & 0o077 or st.st_nlink!=1: raise ValueError('unsafe marker')
                os.fsync(fd)
            finally: os.close(fd)
            fd=os.open(os.path.dirname(r['path']),os.O_RDONLY|os.O_DIRECTORY)
            try: os.fsync(fd)
            finally: os.close(fd)
            db.execute('UPDATE ame_identity SET revoked=1'); db.execute('UPDATE ame_turns SET body=NULL')
            result=db.execute('DELETE FROM ame_entries').rowcount
        else: raise ValueError('unknown operation')
        if op != 'privateHistory': db.commit()
    print(json.dumps(result,ensure_ascii=False))
finally:
    for db in dbs.values(): db.close()
    for lock in locks: os.close(lock)
