import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {configuration} from '../config.mjs';
import {Database} from '../database.mjs';
import {validateCover} from '../covers.mjs';

// One-off corrections, bounded to the inspected records and their expected values.
export async function auditCatalog(db,images,{apply=false}={}){
 if(!Array.isArray(images)||images.length>100)throw new Error('Некоректний список обкладинок.');
 const seen=new Set(),prepared=[];
 for(const item of images){
  if(!Number.isSafeInteger(item.id)||item.id<3||item.id>101||[51,82,96].includes(item.id)||!/^(97[89]\d{10})$/.test(item.isbn)||seen.has(item.id))throw new Error('Некоректна ідентифікація обкладинки.');
  seen.add(item.id);prepared.push({...item,cover:await validateCover(item.cover)});
 }
 return db.transaction(async()=>{
  const out={mode:apply?'apply':'dry-run',updated:[],removed:[],coversAdded:[],coversPreserved:[]};
  const own=await db.one('SELECT * FROM books WHERE id=?',2);
  if(!own||own.isbn!=='9789660601925'||own.author!=='Гай річі'||own.title!=='Білий Попіл')throw new Error('Наявна книга змінилася; звірте її ще раз.');
  if(await db.one('SELECT id FROM books WHERE isbn=? AND id<>?', '9786176795261',2))throw new Error('Правильний ISBN вже використовується іншим записом.');
  if(apply)await db.run('UPDATE books SET author=?,isbn=? WHERE id=?','Ілларіон Павлюк','9786176795261',2);
  out.updated.push({id:2,fields:['author','isbn']});
  const potter=await db.one('SELECT b.*,d.description FROM books b JOIN book_details d ON d.book_id=b.id WHERE b.id=?',14);
  if(!potter||potter.isbn!=='9786175851128'||potter.author!=='Jack Thorne; John Tiffany'||!potter.description.startsWith('Демонстраційний бібліографічний запис.'))throw new Error('Запис Гаррі Поттера змінився.');
  if(apply)await db.run('UPDATE books SET author=? WHERE id=?','Джоан Ролінґ; Джек Торн; Джон Тіффані',14);
  out.updated.push({id:14,fields:['author']});
  const isolation=await db.one('SELECT b.*,d.description,d.year FROM books b JOIN book_details d ON d.book_id=b.id WHERE b.id=?',82);
  if(!isolation||isolation.isbn!=='9780674268784'||isolation.title!=='В ізоляції'||isolation.year!==2018||!isolation.description.startsWith('Демонстраційний бібліографічний запис.'))throw new Error('Запис «В ізоляції» змінився.');
  if(apply){
   await db.run('UPDATE books SET title=? WHERE id=?','In Isolation: Dispatches from Occupied Donbas / В ізоляції',82);
   await db.run('UPDATE book_details SET year=?,description=? WHERE book_id=?',2022,'Демонстраційний бібліографічний запис. Фізична наявність у бібліотеці не підтверджена. Англомовне видання. Джерело: https://www.huri.harvard.edu/news/new-huri-books-stanislav-aseyev-and-volodymyr-rafeyenko',82);
  }
  out.updated.push({id:82,fields:['title','year','description']});
  const banned=await db.one('SELECT b.id,b.isbn,d.description FROM books b JOIN book_details d ON d.book_id=b.id WHERE b.id=?',51);
  if(!banned||banned.isbn!=='9789663123288'||!banned.description.startsWith('Демонстраційний бібліографічний запис.'))throw new Error('Суперечливий запис змінився.');
  const linked=await db.one('SELECT (SELECT count(*) FROM copies WHERE book_id=?) + (SELECT count(*) FROM reservations WHERE book_id=?) + (SELECT count(*) FROM wishlist WHERE book_id=?) AS n',51,51,51);
  if(linked.n)throw new Error('Видання має пов’язані примірники або читацькі дії; автоматичне видалення неможливе.');
  if(apply){await db.run('DELETE FROM book_authors WHERE book_id=?',51);await db.run('DELETE FROM book_details WHERE book_id=?',51);await db.run('DELETE FROM books WHERE id=?',51);}
  out.removed.push({id:51,isbn:'9789663123288',reason:'російськомовне видання'});
  for(const item of prepared){
   const row=await db.one('SELECT b.isbn,d.description,d.cover FROM books b JOIN book_details d ON d.book_id=b.id WHERE b.id=?',item.id);
   if(!row||row.isbn!==item.isbn||!row.description.startsWith('Демонстраційний бібліографічний запис.'))throw new Error(`Дані книги ${item.id} змінилися; зображення не застосовано.`);
   if(row.cover){out.coversPreserved.push(item.id);continue;}
   if(apply)await db.run('UPDATE book_details SET cover=? WHERE book_id=?',item.cover,item.id);
   out.coversAdded.push(item.id);
  }
  if(apply){
   await db.run('INSERT INTO audit(actor_id,message,created_at) VALUES(?,?,?)',null,`Звірка каталогу: виправлено 3 записи, видалено російськомовне видання, додано ${out.coversAdded.length} перевірених обкладинок`,new Date().toISOString());
   await db.changed();
  }
  return out;
 },{lock:apply,readOnly:!apply});
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 let db;
 try{
  const [file,mode]=process.argv.slice(2);
  if(!file||!['--dry-run','--apply'].includes(mode))throw new Error('Використання: node scripts/audit-catalog-2026-11-08.mjs <обкладинки.json> --dry-run|--apply');
  const images=JSON.parse(await readFile(file,'utf8')),config=await configuration();
  db=await Database.open({databaseUrl:config.databaseUrl,dataDir:config.databasePath});
  console.log(JSON.stringify(await auditCatalog(db,images,{apply:mode==='--apply'})));
 }catch(error){console.error(error.message);process.exitCode=1;}finally{await db?.close();}
}
