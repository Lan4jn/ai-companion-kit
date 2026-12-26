import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Memory} from '../src/memory.js';

test('durable capacity rejects new batches without discarding retry credentials', t => {
 const dir=fs.mkdtempSync(path.join(process.env.TMPDIR,'durable-capacity-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const m=new Memory({dir,maxDurableTurns:1});
 const turn={where:'private:123',who:'123',text:'hello',reply:'world'};
 assert.equal(m.logDurableTurn('a',turn),'written');
 assert.throws(()=>m.logDurableTurn('b',turn),/durable.*capacity/i);
 assert.equal(new Memory({dir,maxDurableTurns:1}).logDurableTurn('a',turn),'existing');
 assert.deepEqual(m.sessionTurns(turn.where).map(row=>row.batchId),['a']);
});

test('unknown files occupy capacity and a stale writer lock fails closed', t => {
 const dir=fs.mkdtempSync(path.join(process.env.TMPDIR,'durable-capacity-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const m=new Memory({dir,maxDurableTurns:1});
 const turn={where:'private:123',who:'123',text:'hello',reply:'world'};
 fs.mkdirSync(path.join(dir,'durable-turns'));
 fs.writeFileSync(path.join(dir,'durable-turns','.unknown'),'unknown');
 assert.throws(()=>m.logDurableTurn('a',turn),/capacity/);
 assert.equal(fs.readFileSync(path.join(dir,'durable-turns','.unknown'),'utf8'),'unknown');
 fs.mkdirSync(path.join(dir,'durable-turns.lock'));
 assert.throws(()=>m.logDurableTurn('a',turn),/locked/);
});

test('oversized history is rejected without creating a marker', t => {
 const dir=fs.mkdtempSync(path.join(process.env.TMPDIR,'durable-capacity-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const m=new Memory({dir});
 assert.throws(()=>m.logDurableTurn('a',{where:'private:1',who:'1',text:'x'.repeat(1024*1024),reply:'ok'}),/too large/);
 assert.deepEqual(fs.readdirSync(path.join(dir,'durable-turns')),[]);
});
