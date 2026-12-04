import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {configuration} from '../config.mjs';
import {Database} from '../database.mjs';

// One-off cleanup of explicitly identified demo records. Refuse to remove
// books that gained a cover, circulation history or a reader association.
export async function removeUnillustrated(db,items,{apply=false}={}){
 if(!Array.isArray(items)||!items.length||items.length>100)throw new Error('Некоректний перелік книг.');
 const seen=new Set();
 for(const x of items){if(!Number.isSafeInteger(x.id)||x.id<1||typeof x.isbn!=='string'||!/^97[89]\d{10}$/.test(x.isbn)||seen.has(x.id))throw new Error('Некоректний ID або ISBN.');seen.add(x.id);}
 return db.transaction(async()=>{
  const result={mode:apply?'apply':'dry-run',books:[],copies:0};
  for(const x of items){
   const row=await db.one(`SELECT b.id,b.isbn,d.description,d.cover FROM books b JOIN book_details d ON d.book_id=b.id WHERE b.id=?`,x.id);
   if(!row||row.isbn!==x.isbn||!row.description.startsWith('Демонстраційний бібліографічний запис.')||row.cover)throw new Error(`Книга ${x.id} змінилася або має обкладинку; операцію скасовано.`);
   const links=await db.one(`SELECT (SELECT count(*) FROM loans l JOIN copies c ON c.id=l.copy_id WHERE c.book_id=?) + (SELECT count(*) FROM reservations WHERE book_id=?) + (SELECT count(*) FROM wishlist WHERE book_id=?) + (SELECT count(*) FROM withdrawals w JOIN copies c ON c.id=w.copy_id WHERE c.book_id=?) AS n`,x.id,x.id,x.id,x.id);
   if(links.n)throw new Error(`Книга ${x.id} має пов’язані дані читачів або історію; операцію скасовано.`);
   const copies=(await db.one('SELECT count(*) AS n FROM copies WHERE book_id=?',x.id)).n;
   if(apply){
    await db.run('DELETE FROM copies WHERE book_id=?',x.id);
    await db.run('DELETE FROM book_authors WHERE book_id=?',x.id);
    await db.run('DELETE FROM book_details WHERE book_id=?',x.id);
    await db.run('DELETE FROM books WHERE id=?',x.id);
   }
   result.books.push({id:x.id,isbn:x.isbn,copies});result.copies+=copies;
  }
  if(apply){
   await db.run('INSERT INTO audit(actor_id,message,created_at) VALUES(?,?,?)',null,`Прибрано ${result.books.length} тестових книг без обкладинок та ${result.copies} тестових примірників`,new Date().toISOString());
   await db.changed();
  }
  return result;
 },{lock:apply,readOnly:!apply});
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 let db;
 try{
  const [file,mode]=process.argv.slice(2);
  if(!file||!['--dry-run','--apply'].includes(mode))throw new Error('Використання: node scripts/remove-unillustrated.mjs <перелік.json> --dry-run|--apply');
  const items=JSON.parse(await readFile(file,'utf8')),config=await configuration();
  db=await Database.open({databaseUrl:config.databaseUrl,dataDir:config.databasePath});
  console.log(JSON.stringify(await removeUnillustrated(db,items,{apply:mode==='--apply'})));
 }catch(error){console.error(error.message);process.exitCode=1;}finally{await db?.close();}
}
