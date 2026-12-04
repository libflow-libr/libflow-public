import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../database.mjs';
import {FrontendLibrary} from '../frontend-library.mjs';
import {removeUnillustrated} from '../scripts/remove-unillustrated.mjs';
import {fixtureDatabaseOptions} from './test-database.mjs';

test('cleanup removes only unchanged demo records without reader history and rolls back on conflicts',async t=>{
 const db=await Database.open(await fixtureDatabaseOptions(t));
 try{
  await new FrontendLibrary(db).initialize();
  await db.run('INSERT INTO users(id,name,role) VALUES(?,?,?)',1,'Тест','reader');
  const items=[{id:1,isbn:'9780000000001'},{id:2,isbn:'9780000000002'}];
  for(const x of items){
   await db.run('INSERT INTO books(id,title,author,isbn,category,color) VALUES(?,?,?,?,?,?)',x.id,`Книга ${x.id}`,'Автор',x.isbn,'Тест','#fff');
   await db.run('INSERT INTO book_details(book_id,description,cover) VALUES(?,?,?)',x.id,'Демонстраційний бібліографічний запис. Тест','');
  }
  await db.run('INSERT INTO copies(book_id,inventory,number) VALUES(?,?,?)',1,'A-001',1);
  assert.equal((await removeUnillustrated(db,items)).copies,1);
  await db.run('INSERT INTO wishlist(user_id,book_id) VALUES(?,?)',1,2);
  await assert.rejects(()=>removeUnillustrated(db,items,{apply:true}),/пов’язані дані/);
  assert.equal((await db.one('SELECT count(*) AS n FROM books')).n,2);
  assert.equal((await db.one('SELECT count(*) AS n FROM copies')).n,1);
  await db.run('DELETE FROM wishlist WHERE user_id=?',1);
  await db.run('UPDATE book_details SET cover=? WHERE book_id=?','обкладинка',2);
  await assert.rejects(()=>removeUnillustrated(db,items,{apply:true}),/має обкладинку/);
  await db.run('UPDATE book_details SET cover=? WHERE book_id=?','',2);
  const result=await removeUnillustrated(db,items,{apply:true});
  assert.equal(result.books.length,2);assert.equal(result.copies,1);
  assert.equal((await db.one('SELECT count(*) AS n FROM books')).n,0);
 }finally{await db.close();}
});
