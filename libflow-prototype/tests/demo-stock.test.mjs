import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Database} from '../database.mjs';
import {FrontendLibrary} from '../frontend-library.mjs';
import {importDemoBooks} from '../scripts/import-demo-books.mjs';
import {stockDemoBooks} from '../scripts/stock-demo-books.mjs';
import {fixtureDatabaseOptions} from './test-database.mjs';

test('demo stock is additive, bounded, repeatable, and rolls back on changed identity',async t=>{
 const doc=JSON.parse(await readFile(new URL('../../docs/data/demo-books-2026-11-08.json',import.meta.url),'utf8'));
 const db=await Database.open(await fixtureDatabaseOptions(t));
 try{
  const library=new FrontendLibrary(db);await library.initialize();
  const original=await db.run('INSERT INTO books(title,author,isbn,category,color) VALUES(?,?,?,?,?)','Власна книга','Автор','9780000000000','Інше','#fff');
  await db.run('INSERT INTO copies(book_id,inventory,number) VALUES(?,?,?)',original.lastInsertRowid,'ORIGINAL-001',1);
  const imported=await importDemoBooks(db,doc,{apply:true});
  const preview=await stockDemoBooks(db,imported.inserted);
  assert.equal((await db.one('SELECT count(*) AS n FROM copies')).n,1);
  assert.deepEqual(new Set(preview.items.map(x=>x.after)),new Set([0,1,2,3,4,5]));
  const applied=await stockDemoBooks(db,imported.inserted,{apply:true});
  assert.deepEqual(applied.items,preview.items);
  assert.equal((await db.one('SELECT count(*) AS n FROM copies WHERE book_id=?',original.lastInsertRowid)).n,1);
  assert.equal((await stockDemoBooks(db,imported.inserted,{apply:true})).items.reduce((n,x)=>n+x.added,0),0);
  const count=(await db.one('SELECT count(*) AS n FROM copies')).n;
  await assert.rejects(()=>stockDemoBooks(db,[...imported.inserted,{id:original.lastInsertRowid,isbn:'9780000000000'}],{apply:true}),/демонстраційний запис/);
  assert.equal((await db.one('SELECT count(*) AS n FROM copies')).n,count);
 }finally{await db.close();}
});
