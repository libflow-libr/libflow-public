import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Database} from '../database.mjs';
import {FrontendLibrary} from '../frontend-library.mjs';
import {catalog} from '../queries.mjs';
import {importDemoBooks} from '../scripts/import-demo-books.mjs';
import {fixtureDatabaseOptions} from './test-database.mjs';

test('demo catalog import is additive, searchable, idempotent, and creates no physical copies',async t=>{
 const document=JSON.parse(await readFile(new URL('../../docs/data/demo-books-2026-11-08.json',import.meta.url),'utf8'));
 const db=await Database.open(await fixtureDatabaseOptions(t));
 try{
  const library=new FrontendLibrary(db);await library.initialize();
  const first=document.books[0];
  const existing=await db.run('INSERT INTO books(title,author,isbn,category,color) VALUES(?,?,?,?,?)',first.title,first.author,first.isbn,first.category,'#000');
  await db.run('INSERT INTO book_details(book_id,description,year) VALUES(?,?,?)',existing.lastInsertRowid,'Наявні дані',1999);
  await db.run('INSERT INTO copies(book_id,inventory,number) VALUES(?,?,?)',existing.lastInsertRowid,'ORIGINAL-001',1);
  const preview=await importDemoBooks(db,document);assert.equal(preview.inserted.length,document.books.length-1);assert.equal((await db.one('SELECT count(*) AS n FROM books')).n,1);
  const result=await importDemoBooks(db,document,{apply:true});assert.equal(result.inserted.length,document.books.length-1);assert.equal(result.skipped.length,1);
  assert.equal((await db.one('SELECT count(*) AS n FROM copies')).n,1);
  assert.equal((await db.one('SELECT description FROM book_details WHERE book_id=?',existing.lastInsertRowid)).description,'Наявні дані');
  const demo=await db.one('SELECT d.description FROM book_details d WHERE d.book_id=?',result.inserted[0].id);assert.match(demo.description,/Фізична наявність.*не підтверджена/);
  assert.equal((await catalog(db,new URLSearchParams({search:'Гаррі Поттер'}))).total>0,true);
  assert.equal((await catalog(db,new URLSearchParams({search:'Ролінґ'}))).total>0,true);
  assert.equal((await catalog(db,new URLSearchParams({search:'Rowling'}))).total>0,true);
  assert.equal((await catalog(db,new URLSearchParams({search:result.inserted[0].isbn}))).total,1);
  assert.equal((await importDemoBooks(db,document,{apply:true})).inserted.length,0);
  await assert.rejects(()=>importDemoBooks(db,{...document,physicalCopies:1},{apply:true}),/Некоректний файл/);
  assert.equal((await db.one('SELECT count(*) AS n FROM books')).n,document.books.length);
 }finally{await db.close();}
});
