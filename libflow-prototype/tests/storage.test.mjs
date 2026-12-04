import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readdir,readFile} from 'node:fs/promises';
import {join,resolve,sep,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Database} from '../database.mjs';
import {FrontendLibrary} from '../frontend-library.mjs';
import {importSqlite} from '../import-sqlite.mjs';
import {backup,restore} from '../backup.mjs';
import {AccountMail} from '../mail.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
async function folder(t){const dir=await mkdtemp(join(root,'.test-storage-'));t.after(async()=>{if(!resolve(dir).startsWith(root+sep+'.test-storage-'))throw new Error('Invalid cleanup target');await rm(dir,{recursive:true,force:true});});return dir;}
async function seeded(){const db=await Database.open({dataDir:':memory:'}),l=new FrontendLibrary(db);await l.initialize({seed:true});return {db,l};}
test('fresh installation waits for the library calendar before accepting reservations',async()=>{
 const db=await Database.open({dataDir:':memory:'}),l=new FrontendLibrary(db,()=>new Date('2026-11-05T09:00:00Z'));
 try{
  await l.initialize();assert.deepEqual((await l.settings()).weekdays,[]);
  assert.equal((await l.state(0)).scheduleLabel,'Графік ще не налаштовано');
  await db.run("INSERT INTO users(id,name,role) VALUES(1,'Reader','reader'),(99,'Staff','librarian')");
  const book=(await db.run("INSERT INTO books(title,author,isbn,category,color) VALUES('Book','Author','9780000000099','Test','#fff')")).lastInsertRowid;
  await db.run("INSERT INTO copies(book_id,inventory) VALUES(?,'test-001')",book);await l.assignCodes();
  await assert.rejects(()=>l.act(1,'reserve',{bookId:book}),/робочий календар/);
  assert.equal((await db.one('SELECT count(*) AS n FROM reservations')).n,0);
  const schedule={weekdays:[1,2,3,4,5],closedDates:[],closeTime:'18:00',timeZone:'Europe/Kyiv'};
  await assert.rejects(()=>l.act(99,'settings',{...schedule,weeklyHours:null}),/годин|інтервал|графік/i);
  await l.act(99,'settings',schedule);await l.act(1,'reserve',{bookId:book});
  const hold=await db.one('SELECT * FROM reservations');assert.equal(hold.status,'ready_for_pickup');assert.equal(hold.deadline,'2026-11-10T16:00:00.000Z');
 }finally{await db.close();}
});

test('PostgreSQL persists across reopen and blocks concurrent local processes',async t=>{
 const dir=await folder(t),file=join(dir,'pg');let db=await Database.open({dataDir:file});
 try{
  const l=new FrontendLibrary(db);await l.initialize({seed:true});await l.act(1,'wishlist',{bookId:3});await l.act(1,'reserve',{bookId:1});
  await assert.rejects(()=>Database.open({dataDir:file}),/вже відкрита/);await db.close();db=await Database.open({dataDir:file});
  const reopened=new FrontendLibrary(db);await reopened.initialize();const state=await reopened.state(1);assert.deepEqual(state.wishlist,[3]);assert.equal(state.reservations[0].status,'waiting');
 }finally{await db.close();}
});
test('SQLite import is atomic and repeatable, retains original IDs and does not change source',async t=>{
 const dir=await folder(t),file=join(dir,'source.sqlite'),source=new DatabaseSync(file);
 source.exec(`CREATE TABLE settings(id INTEGER PRIMARY KEY,value TEXT);CREATE TABLE users(id INTEGER PRIMARY KEY,name TEXT,role TEXT);CREATE TABLE books(id INTEGER PRIMARY KEY,title TEXT,author TEXT,isbn TEXT,category TEXT,color TEXT);CREATE TABLE copies(id INTEGER PRIMARY KEY,book_id INTEGER,inventory TEXT);CREATE TABLE loans(id INTEGER PRIMARY KEY,user_id INTEGER,copy_id INTEGER,issued_at TEXT,due_date TEXT,returned_at TEXT,approved_long INTEGER);CREATE TABLE profiles(user_id INTEGER PRIMARY KEY,email TEXT,phone TEXT);`);
 source.prepare('INSERT INTO settings VALUES(1,?)').run(JSON.stringify({weekdays:[1,2,3,4,5],closedDates:[],closeTime:'18:00',timeZone:'Europe/Kyiv',demoNow:'2026-10-01T00:00:00Z'}));
 source.exec(`INSERT INTO users VALUES(10,'Тест','reader');INSERT INTO profiles VALUES(10,'legacy@example.test','+380123456789');INSERT INTO books VALUES(42,'Стара книга','Автор','9780000000042','Тест','#fff');INSERT INTO copies VALUES(123,42,'LF-123');INSERT INTO loans VALUES(50,10,123,'2026-11-01T00:00:00Z','2026-11-15',NULL,0);`);source.close();
 const db=await Database.open({dataDir:':memory:'});
 try{
  assert.equal(await importSqlite(db,file),true);assert.equal(await importSqlite(db,file),false);
  const l=new FrontendLibrary(db);await l.initialize();const c=await db.one('SELECT * FROM copies WHERE id=123');assert.equal(c.legacy_inventory,'LF-123');assert.equal(c.number,1);assert.match(c.inventory,/^[A-Z]+-001$/);
  assert.equal((await db.one('SELECT * FROM loans WHERE id=50')).copy_id,123);assert.equal((await l.settings()).demoNow,null);
  const check=new DatabaseSync(file,{readOnly:true});try{assert.equal(check.prepare('SELECT inventory FROM copies').get().inventory,'LF-123');}finally{check.close();}
 }finally{await db.close();}
});
test('backup restores circulation, identities and covers; rejects nonempty or incomplete targets atomically',async t=>{
 const dir=await folder(t),{db,l}=await seeded();let target;
 try{
  await l.act(1,'reserve',{bookId:3});await l.act(1,'wishlist',{bookId:4});await db.run("UPDATE book_details SET cover='data:image/webp;base64,dGVzdA==' WHERE book_id=3");
  const file=await backup(db,dir);target=await Database.open({dataDir:':memory:'});const counts=await restore(target,file);assert.equal(counts.books,6);
  const restored=new FrontendLibrary(target);await restored.initialize();assert.deepEqual((await restored.state(1)).wishlist,[4]);assert.equal((await restored.state(1)).reservations[0].status,'ready_for_pickup');
  assert.equal((await target.one('SELECT cover FROM book_details WHERE book_id=3')).cover,'data:image/webp;base64,dGVzdA==');
  await assert.rejects(()=>restore(target,file),/empty target/);await target.close();target=await Database.open({dataDir:':memory:'});
  const {gzipSync}=await import('node:zlib'),broken=join(dir,'broken.gz');await writeFile(broken,gzipSync(JSON.stringify({format:'libflow-backup',version:1})+'\n'+JSON.stringify({table:'users',row:{id:1,name:'test',role:'reader'}})+'\n'));
  await assert.rejects(()=>restore(target,broken),/Incomplete/);assert.equal((await target.one('SELECT count(*) AS n FROM users')).n,0);
  const corrupted=join(dir,'truncated.gz');await writeFile(corrupted,(await readFile(file)).subarray(0,-8));await assert.rejects(()=>restore(target,corrupted));assert.equal((await target.one('SELECT count(*) AS n FROM users')).n,0);
 }finally{await db.close();await target?.close();}
});
test('database constraints protect cross-table copy ownership and concurrent loan/renewal allowances',async()=>{
 const {db,l}=await seeded();try{
  await l.act(99,'issue',{readerId:1,bookId:2});
  const r=await Promise.allSettled([l.act(99,'issue',{readerId:1,bookId:3}),l.act(99,'issue',{readerId:1,bookId:4})]);assert.equal(r.filter(x=>x.status==='fulfilled').length,1);
  const loans=(await l.state(1)).loans;const renewals=await Promise.allSettled(loans.map(x=>l.act(1,'renew',{loanId:x.id})));assert.equal(renewals.filter(x=>x.status==='fulfilled').length,1);
  await assert.rejects(()=>db.run("INSERT INTO loans(user_id,copy_id,issued_at,due_date) VALUES(1,5,'2026-11-05','2026-11-19')"),/reader loan limit/);
  await l.act(3,'reserve',{bookId:5});const hold=(await l.state(3)).reservations[0];
  await assert.rejects(()=>db.run("INSERT INTO loans(user_id,copy_id,issued_at,due_date) VALUES(4,?,'2026-11-05','2026-11-19')",hold.copy_id),/copy unavailable/);
  await assert.rejects(()=>db.run("INSERT INTO withdrawals VALUES(?,'damaged','2026-11-05')",hold.copy_id),/copy unavailable/);
 }finally{await db.close();}
});
test('durable encrypted email outbox retries failure and clears token-bearing payload on success',async t=>{
 const {db}=await seeded(),dir=await folder(t);try{
  let fail=true,sent=0;const mail=new AccountMail(db,{key:Buffer.alloc(32),origin:'http://127.0.0.1:3000',directory:dir,sender:async m=>{if(fail)throw new Error('SMTP unavailable');sent++;assert.match(m.text,/secret-example/);}});
  await db.transaction(()=>mail.enqueue(1,'test@example.test','verify','http://127.0.0.1:3000/#/verify?token=secret-example'));
  assert.ok(!(await db.one('SELECT payload FROM account_email')).payload.includes('secret-example'));
  await mail.deliver();assert.equal((await db.one('SELECT attempts FROM account_email')).attempts,1);
  fail=false;await db.run('UPDATE account_email SET next_attempt=0');await mail.deliver();await mail.deliver();assert.equal(sent,1);assert.equal((await db.one('SELECT payload FROM account_email')).payload,null);
  const local=new AccountMail(db,{key:Buffer.alloc(32),origin:'http://127.0.0.1:3000',directory:dir});await local.enqueue(1,'test@example.test','reset','http://127.0.0.1:3000/#/reset?token=secret-example');await local.deliver();assert.equal((await readdir(dir)).filter(x=>x.endsWith('.eml')).length,1);
 }finally{await db.close();}
});
