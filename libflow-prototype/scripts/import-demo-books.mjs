import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {configuration} from '../config.mjs';
import {Database} from '../database.mjs';
import {FrontendLibrary} from '../frontend-library.mjs';

const marker='Демонстраційний бібліографічний запис. Фізична наявність у бібліотеці не підтверджена.';
function validIsbn(value){
 return /^97[89]\d{10}$/.test(value)&&[...value].reduce((sum,digit,i)=>sum+Number(digit)*(i%2?3:1),0)%10===0;
}
export async function importDemoBooks(db,document,{apply=false}={}){
 if(document?.physicalCopies!==0||!Array.isArray(document.books)||!document.books.length||document.books.length>500)throw new Error('Некоректний файл демонстраційного каталогу.');
 const names=new Set(),isbns=new Set();
 for(const b of document.books){
  const verifiedSource=typeof b?.source==='string'&&(/^https:\/\/openlibrary\.org\/books\/OL\d+M$/.test(b.source)||b.source==='https://www.huri.harvard.edu/news/new-huri-books-stanislav-aseyev-and-volodymyr-rafeyenko');
  if(!b||b.isbn==='9789663123288'||typeof b.title!=='string'||!b.title.trim()||b.title.length>200||typeof b.author!=='string'||!b.author.trim()||b.author.length>200||typeof b.category!=='string'||!b.category.trim()||b.category.length>80||typeof b.isbn!=='string'||!validIsbn(b.isbn)||!verifiedSource||b.year!==null&&(!Number.isInteger(b.year)||b.year<1450||b.year>2100))throw new Error('Некоректні або заборонені бібліографічні дані.');
  const name=b.title.trim().toLocaleLowerCase('uk');if(isbns.has(b.isbn)||names.has(name))throw new Error('Файл містить дублікати книжок.');isbns.add(b.isbn);names.add(name);
 }
 const library=new FrontendLibrary(db),result={mode:apply?'apply':'dry-run',requested:document.books.length,inserted:[],skipped:[],categories:[]};
 return db.transaction(async()=>{
  if(!await db.one('SELECT id FROM settings WHERE id=1'))throw new Error('Бібліотека не ініціалізована.');
  const newCategories=new Set();
  for(const b of document.books){
   const existing=await db.one("SELECT id FROM books WHERE replace(replace(isbn,'-',''),' ','')=? OR lower(title)=lower(?) LIMIT 1",b.isbn,b.title.trim());
   if(existing){result.skipped.push({isbn:b.isbn,id:existing.id});continue;}
   let category=await db.one('SELECT name FROM categories WHERE lower(name)=lower(?)',b.category.trim());
   if(!category){newCategories.add(b.category.trim());if(apply){await db.run('INSERT INTO categories(name) VALUES(?)',b.category.trim());category={name:b.category.trim()};}}
   if(apply){
    const created=await db.run('INSERT INTO books(title,author,isbn,category,color) VALUES(?,?,?,?,?)',b.title.trim(),b.author.trim(),b.isbn,category.name,'#d5dbcd');
    await db.run('INSERT INTO book_details(book_id,description,cover,year) VALUES(?,?,?,?)',created.lastInsertRowid,`${marker} Джерело: ${b.source}`,'',b.year);
    await library.ensureBookCode(created.lastInsertRowid);
    result.inserted.push({isbn:b.isbn,id:created.lastInsertRowid});
   }else result.inserted.push({isbn:b.isbn});
  }
  result.categories=[...newCategories];
  if(apply&&result.inserted.length){
   await db.run('INSERT INTO audit(actor_id,message,created_at) VALUES(?,?,?)',null,`Імпорт демонстраційного каталогу: ${result.inserted.length} книг без примірників`,new Date().toISOString());
   await db.changed();
  }
  return result;
 },{lock:apply,readOnly:!apply});
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 let db;
 try{
  const [file,mode]=process.argv.slice(2);
  if(!file||!['--dry-run','--apply'].includes(mode))throw new Error('Використання: node scripts/import-demo-books.mjs <файл.json> --dry-run|--apply');
  const document=JSON.parse(await readFile(file,'utf8')),config=await configuration();
  db=await Database.open({databaseUrl:config.databaseUrl,dataDir:config.databasePath});
  console.log(JSON.stringify(await importDemoBooks(db,document,{apply:mode==='--apply'})));
 }catch(error){console.error(error.message);process.exitCode=1;}finally{await db?.close();}
}
