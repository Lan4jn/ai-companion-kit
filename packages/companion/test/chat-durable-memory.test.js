import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Memory} from '../src/memory.js';

test('durable turns are visible once across restart and scoped by session', t => {
 const dir=fs.mkdtempSync(path.join(process.env.TMPDIR,'durable-memory-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const m=new Memory({dir}); const turn={where:'private:123',who:'123',text:'hello',reply:'world'};
 assert.equal(m.logDurableTurn('batch-1',turn),'written');
 assert.equal(new Memory({dir}).logDurableTurn('batch-1',turn),'existing');
 assert.throws(()=>m.logDurableTurn('batch-1',{...turn,reply:'different'}),/conflict/);
 assert.equal(m.logDurableTurn('batch-1',{...turn,where:'private:456'}),'written');
 assert.equal(m.sessionTurns('private:123').length,1);
 assert.equal(m.sessionTurns('private:456').length,1);
});
