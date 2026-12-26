#!/usr/bin/env python3
"""Repeat the synthetic AME suite with isolated environment; never uses production data."""
import concurrent.futures
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
FILES = ('worker.py', 'adapter.py', 'test_adapter.py', 'test_worker_chinese.py')

def hashes():
    return {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in FILES}

def main():
    before = hashes()
    print('python:', sys.executable, flush=True)
    print('initial sha256:', before, flush=True)
    with tempfile.TemporaryDirectory(prefix='ame-repeat-') as directory:
        env = {'PATH': '/usr/bin:/bin', 'HOME': directory, 'TMPDIR': directory,
               'PYTHONDONTWRITEBYTECODE': '1'}
        cmd = [sys.executable, '-m', 'unittest', '-q']
        def run(label):
            result = subprocess.run(cmd, cwd=ROOT, env=env, text=True, capture_output=True)
            return label, result.returncode, result.stdout, result.stderr
        results = [run('serial-' + str(i)) for i in range(1, 4)]
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
            results.extend(executor.map(run, ('concurrent-1', 'concurrent-2', 'concurrent-3')))
        for label, code, stdout, stderr in results:
            print(f'{label} exit={code}\n{stdout}{stderr}', flush=True)
        after = hashes()
        print('final sha256:', after, flush=True)
        if before != after:
            print('ERROR: tested files changed during execution', file=sys.stderr)
        return int(before != after or any(code for _, code, _, _ in results))

if __name__ == '__main__':
    sys.exit(main())
