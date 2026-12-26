#!/usr/bin/env python3
"""Offline synthetic smoke check for the optional, pinned sqlite-vec wheel."""
import sqlite3
import sqlite_vec


def main():
    db = sqlite3.connect(':memory:')
    try:
        db.enable_load_extension(True)
        try:
            sqlite_vec.load(db)
        finally:
            db.enable_load_extension(False)
        version = db.execute('select vec_version()').fetchone()[0]
        db.execute('create virtual table samples using vec0(embedding float[3])')
        db.execute('insert into samples(rowid,embedding) values (?,?)',
                   (1, sqlite_vec.serialize_float32([1.0, 2.0, 3.0])))
        db.execute('insert into samples(rowid,embedding) values (?,?)',
                   (2, sqlite_vec.serialize_float32([4.0, 5.0, 6.0])))
        rows = db.execute('select rowid from samples where embedding match ? and k = 1',
                          (sqlite_vec.serialize_float32([1.0, 2.0, 3.0]),)).fetchall()
        if rows != [(1,)]:
            raise AssertionError(f'unexpected vector result: {rows!r}')
        print(f'sqlite={sqlite3.sqlite_version} vec={version} nearest={rows[0][0]}')
    finally:
        db.close()


if __name__ == '__main__':
    main()
