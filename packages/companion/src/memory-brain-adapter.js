import { createHash } from 'node:crypto';
import { mkdirSync, lstatSync, openSync, closeSync, constants } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('./memory-brain-worker.py', import.meta.url));
const fields = ['tenant','platform','type','session','user'];
const valid = x => typeof x === 'string' && x.trim() === x && x.length > 0 && x.length <= 512;
function run(python, engineRoot, request) {
 return new Promise((resolvePromise, reject) => {
  const p = spawn(python, [worker, engineRoot], {stdio:['pipe','pipe','pipe'], env:{LANG:'C.UTF-8', PATH:'/usr/bin:/bin'}});
  let out = '', err = ''; const timer = setTimeout(() => p.kill('SIGKILL'), 10000);
  p.stdout.on('data', chunk => { out += chunk; if (out.length > 1000000) p.kill('SIGKILL'); });
  p.stderr.on('data', chunk => { err += chunk; if (err.length > 100000) p.kill('SIGKILL'); });
  p.on('error', error => { clearTimeout(timer); reject(error); });
  p.on('close', code => { clearTimeout(timer); if (code !== 0) return reject(new Error('memory-brain unavailable')); try { resolvePromise(JSON.parse(out)); } catch { reject(new Error('invalid memory-brain output')); } });
  p.stdin.on('error', () => {}); p.stdin.end(JSON.stringify(request));
 });
}
export function createMemoryBrain({enabled = false, directory, authorize, python = '/usr/bin/python3', engineRoot = '/root/memory-brain'} = {}) {
 async function scoped(context, source, operation) {
  if (!enabled) return null;
  if (typeof authorize !== 'function' || !context || fields.some(k => !valid(context[k])) || !valid(source)) throw new Error('invalid memory scope');
  const scope = Object.fromEntries(fields.map(k => [k, context[k]]));
  if (await authorize(Object.freeze({...context}), operation, source) !== true) throw new Error('memory access denied');
  const hash = createHash('sha256').update(JSON.stringify([scope, source])).digest('hex');
  if (!directory || !resolve(directory).startsWith('/')) throw new Error('memory directory required');
  mkdirSync(directory, {recursive:true, mode:0o700});
  const st = lstatSync(directory);
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid() || (st.mode & 0o077)) throw new Error('unsafe memory directory');
  const path = join(directory, `${hash}.sqlite3`);
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600); closeSync(fd);
  const db = lstatSync(path);
  if (!db.isFile() || db.uid !== process.getuid() || (db.mode & 0o077) || db.nlink !== 1) throw new Error('unsafe memory database');
  return {scope, path, source};
 }
 return {
  async rankCandidates(context, {query, candidates, limit = 3} = {}) {
   if (!enabled) return [];
   if (!valid(query) || !Array.isArray(candidates) || candidates.length > 30 || !Number.isInteger(limit) || limit < 1 || limit > 20 || !context || fields.some(k => !valid(context[k])) || typeof authorize !== 'function') throw new Error('invalid candidate query');
   const snapshot = candidates.map(c => ({text:c?.text, source:c?.source, evidence:c?.evidence}));
   if (snapshot.some(c => !valid(c.text) || !valid(c.source) || !valid(c.evidence))) throw new Error('source and evidence required');
   const scope = Object.fromEntries(fields.map(k => [k, context[k]]));
   if (await authorize(Object.freeze({...scope}), 'rankCandidates', 'internet-candidates') !== true) throw new Error('memory access denied');
   if (!snapshot.length) return [];
   return run(python, engineRoot, {operation:'rankCandidates', query, candidates:snapshot, limit});
  },
  async remember(context, record) {
   if (!enabled) return null;
   if (!record) throw new Error('source and evidence required');
   const snapshot = {text:record.text, source:record.source, evidence:record.evidence};
   if (!valid(snapshot.text) || !valid(snapshot.source) || !valid(snapshot.evidence)) throw new Error('source and evidence required');
   const s = await scoped(context, snapshot.source, 'remember');
   return run(python, engineRoot, {...s, operation:'remember', record:snapshot});
  },
  async recall(context, {query, sources, limit = 3} = {}) {
   if (!enabled) return [];
   if (!valid(query) || !Array.isArray(sources) || sources.length !== 1 || !valid(sources[0]) || !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('invalid memory query');
   const s = await scoped(context, sources[0], 'recall');
   return run(python, engineRoot, {...s, operation:'recall', query, limit});
  }
 };
}
