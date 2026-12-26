"""Synthetic-only scope/source ledger with ephemeral agent-memory-engine ranking.

Not an authentication boundary: caller supplies trusted policy and identity.
"""
import hashlib
import sqlite3
import uuid

from agent_memory.models import MemoryItem, MemoryType
from agent_memory.storage.sqlite_backend import SQLiteBackend


class AccessDenied(Exception):
    pass


class Forgotten(Exception):
    pass


class SyntheticMemory:
    def __init__(self, path, grants):
        self.grants = {key: frozenset(value) for key, value in grants.items()}
        self.db = sqlite3.connect(str(path), timeout=10, isolation_level=None)
        self.db.execute('PRAGMA secure_delete=ON')
        self.db.execute('CREATE TABLE IF NOT EXISTS entries (scope TEXT NOT NULL, source TEXT NOT NULL, evidence TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(scope,source,evidence))')
        self.db.execute('CREATE TABLE IF NOT EXISTS tombstones (scope TEXT NOT NULL, source TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(scope,source,digest))')

    def _authorize(self, scope, source, action):
        if not isinstance(scope, str) or not scope or not isinstance(source, str) or not source or action not in self.grants.get((scope, source), ()):
            raise AccessDenied('scope/source/action denied')

    @staticmethod
    def _digest(evidence):
        if not isinstance(evidence, str) or not evidence.strip():
            raise ValueError('evidence required')
        return hashlib.sha256(evidence.encode()).hexdigest()

    def remember(self, scope, source, evidence, text):
        self._authorize(scope, source, 'write')
        digest = self._digest(evidence)
        if not isinstance(text, str) or not text.strip():
            raise ValueError('text required')
        self.db.execute('BEGIN IMMEDIATE')
        try:
            if self.db.execute('SELECT 1 FROM tombstones WHERE scope=? AND source=? AND digest=?', (scope, source, digest)).fetchone():
                raise Forgotten('evidence forgotten')
            old = self.db.execute('SELECT text FROM entries WHERE scope=? AND source=? AND evidence=?', (scope, source, evidence)).fetchone()
            if old and old[0] != text:
                raise ValueError('evidence conflict')
            if not old:
                self.db.execute('INSERT INTO entries VALUES (?,?,?,?)', (scope, source, evidence, text))
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise

    def forget(self, scope, source, evidence):
        self._authorize(scope, source, 'forget')
        digest = self._digest(evidence)
        self.db.execute('BEGIN IMMEDIATE')
        try:
            self.db.execute('INSERT OR IGNORE INTO tombstones VALUES (?,?,?)', (scope, source, digest))
            self.db.execute('DELETE FROM entries WHERE scope=? AND source=? AND evidence=?', (scope, source, evidence))
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise

    def recall(self, scope, source, query, limit=10):
        self._authorize(scope, source, 'read')
        if not isinstance(query, str) or not query.strip() or not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 100:
            raise ValueError('invalid query or limit')
        # Hold the write lock throughout ranking: a completed forget cannot be
        # followed by a read based on a stale snapshot from this ledger.
        self.db.execute('BEGIN IMMEDIATE')
        engine = None
        try:
            rows = self.db.execute('SELECT evidence,text FROM entries WHERE scope=? AND source=?', (scope, source)).fetchall()
            engine = SQLiteBackend(':memory:', prefer_sqlite_vec=False)
            evidence_by_id = {}
            for evidence, text in rows:
                mid = uuid.uuid4().hex
                evidence_by_id[mid] = evidence
                engine.add_memory(MemoryItem(id=mid, content=text, memory_type=MemoryType.EPISODIC, embedding=[], source_id=source))
            result = [{'text': item.content, 'source': source, 'evidence': evidence_by_id[item.id]} for item, _ in engine.search_full_text(query, limit)]
            self.db.commit()
            return result
        except BaseException:
            self.db.rollback()
            raise
        finally:
            if engine is not None:
                engine.close()

    def close(self):
        self.db.close()
