import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {Database} from '../database.mjs';
import {FrontendLibrary} from '../frontend-library.mjs';
import {auditCatalog} from '../scripts/audit-catalog-2026-11-08.mjs';
import {fixtureDatabaseOptions} from './test-database.mjs';

test('catalog corrections preserve existing copies and reject removal with dependencies',async t=>{
 const db=await Database.open(await fixtureDatabaseOptions(t));
 try{
  const lib=new FrontendLibrary(db);await lib.initialize();
  await db.run('INSERT INTO books(id,title,author,isbn,category,color) VALUES(?,?,?,?,?,?)',2,'Білий Попіл','Гай річі','9789660601925','Детектив','#fff');
  await db.run('INSERT INTO book_details(book_id,description,cover,year) VALUES(?,?,?,?)',2,'Наявний запис','оригінальна обкладинка',2025);
  await db.run('INSERT INTO copies(book_id,inventory,number) VALUES(?,?,?)',2,'ORIGINAL-001',1);
  for(const [id,title,author,isbn,year] of [[3,'Гобіт','Толкін','9786176642145',2020],[14,'Гаррі Поттер і прокляте дитя','Jack Thorne; John Tiffany','9786175851128',2016],[51,'Пригоди бравого вояка Швейка','Ярослав Гашек','9789663123288',2005],[82,'В ізоляції','Станіслав Асєєв','9780674268784',2018]]){
   await db.run('INSERT INTO books(id,title,author,isbn,category,color) VALUES(?,?,?,?,?,?)',id,title,author,isbn,'Тест','#fff');
   await db.run('INSERT INTO book_details(book_id,description,year) VALUES(?,?,?)',id,'Демонстраційний бібліографічний запис. Тест',year);
  }
  const image=await sharp({create:{width:20,height:30,channels:3,background:'#00aa55'}}).jpeg().toBuffer();
  const images=[{id:3,isbn:'9786176642145',cover:'data:image/jpeg;base64,'+image.toString('base64')}];
  const preview=await auditCatalog(db,images);assert.equal(preview.coversAdded.length,1);
  assert.equal((await db.one('SELECT isbn FROM books WHERE id=2')).isbn,'9789660601925');
  await db.run('INSERT INTO copies(book_id,inventory,number) VALUES(?,?,?)',51,'BLOCKED-001',1);
  await assert.rejects(()=>auditCatalog(db,images,{apply:true}),/пов’язані примірники/);
  assert.equal((await db.one('SELECT isbn FROM books WHERE id=2')).isbn,'9789660601925');
  await db.run('DELETE FROM copies WHERE book_id=?',51);
  const result=await auditCatalog(db,images,{apply:true});assert.equal(result.coversAdded.length,1);
  assert.equal((await db.one('SELECT isbn FROM books WHERE id=2')).isbn,'9786176795261');
  assert.equal((await db.one('SELECT cover FROM book_details WHERE book_id=2')).cover,'оригінальна обкладинка');
  assert.equal((await db.one('SELECT count(*) AS n FROM copies WHERE book_id=2')).n,1);
  assert.equal(await db.one('SELECT id FROM books WHERE id=51'),undefined);
  assert.equal((await db.one('SELECT year FROM book_details WHERE book_id=82')).year,2022);
  assert.match((await db.one('SELECT cover FROM book_details WHERE book_id=3')).cover,/^data:image\/webp;base64,/);
 }finally{await db.close();}
});
