"""Single-operation bridge to the real memory_core engine; stdin contains private data."""
import json
import os
import sqlite3
import sys

os.umask(0o077)
if len(sys.argv) != 2 or not os.path.isabs(sys.argv[1]):
    raise ValueError('absolute engine root required')
sys.path.insert(0, sys.argv[1])
from memory_core.store import Store
from memory_core.engine import MemoryEngine

request = json.load(sys.stdin)
# Candidate ranking is deliberately ephemeral. The source ledger remains the
# authority for eligibility, deletion, evidence and retention on every query.
store = Store(':memory:' if request['operation'] == 'rankCandidates' else request['path'])
try:
    engine = MemoryEngine(store)
    if request['operation'] == 'rankCandidates':
        originals = {}
        for record in request['candidates']:
            mid = engine.remember(record['text'], source=record['source'], visibility='private')
            originals[mid] = record
        result = [originals[hit['id']] for hit in engine.recall(request['query'], k=request['limit'], touch=False)]
    elif request['operation'] == 'remember':
        record = request['record']
        # Unique evidence within this scope/source DB makes redelivery and concurrent
        # workers idempotent, including a retry after an uncertain worker response.
        store.conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS adapter_evidence_unique ON memories(json_extract(meta, '$.evidence')) WHERE json_extract(meta, '$.adapter_version') = 1")
        store.conn.commit()
        try:
            result = engine.remember(record['text'], source=record['source'], visibility='private',
                                     meta={'scope': request['scope'], 'evidence': record['evidence'], 'adapter_version': 1})
        except sqlite3.IntegrityError:
            store.conn.rollback()
            row = store.conn.execute("SELECT id, text, source, meta FROM memories WHERE json_extract(meta, '$.adapter_version') = 1 AND json_extract(meta, '$.evidence') = ?", (record['evidence'],)).fetchone()
            if not row or row['text'] != record['text'] or row['source'] != record['source'] or json.loads(row['meta']).get('scope') != request['scope']:
                raise
            result = row['id']
    else:
        # Never let provenance-free or misplaced rows influence candidate generation,
        # ranking or graph expansion, even if a database was externally modified.
        for original in store.conn.execute('SELECT source, meta FROM memories'):
            try:
                meta = json.loads(original['meta'])
            except (ValueError, TypeError):
                raise ValueError('invalid provenance')
            if (original['source'] != request['source'] or meta.get('scope') != request['scope']
                    or meta.get('adapter_version') != 1 or not isinstance(meta.get('evidence'), str) or not meta['evidence']):
                raise ValueError('invalid provenance')
        result = []
        for hit in engine.recall(request['query'], k=request['limit'], touch=False):
            original = store.get_memory(hit['id'])
            meta = original.get('meta') or {}
            if (original.get('source') != request['source'] or meta.get('scope') != request['scope']
                    or meta.get('adapter_version') != 1 or not isinstance(meta.get('evidence'), str) or not meta['evidence']):
                continue
            hit.update(source=original['source'], evidence=meta['evidence'])
            result.append(hit)
    print(json.dumps(result, ensure_ascii=False))
finally:
    store.conn.close()
