import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {configuration} from '../config.mjs';
import {Database} from '../database.mjs';
import {FrontendLibrary} from '../frontend-library.mjs';
import {AccountMail} from '../mail.mjs';

// Only the previously imported, still explicitly marked demonstration records.
export async function stockDemoBooks(db, records, {apply=false,mail}={}) {
 if(!Array.isArray(records)||!records.length||records.length>500)throw new Error('Некоректний перелік демонстраційних книг.');
 const seen=new Set();
 for(const b of records){if(!Number.isSafeInteger(b.id)||b.id<1||!/^97[89]\d{10}$/.test(b.isbn)||seen.has(b.id))throw new Error('Некоректний запис або повторний ID.');seen.add(b.id);}
 const library=new FrontendLibrary(db);library.mail=mail;
 return db.transaction(async()=>{
  const items=[];
  for(const b of records){
   const row=await db.one(`SELECT b.id,b.isbn,d.description FROM books b LEFT JOIN book_details d ON d.book_id=b.id WHERE b.id=?`,b.id);
   if(!row||row.isbn!==b.isbn||!row.description?.startsWith('Демонстраційний бібліографічний запис.'))throw new Error(`Змінено або відсутній демонстраційний запис ${b.id}; операцію скасовано.`);
   const before=(await db.one('SELECT count(*) AS n FROM copies c WHERE c.book_id=? AND NOT EXISTS(SELECT 1 FROM withdrawals w WHERE w.copy_id=c.id)',b.id)).n;
   const target=createHash('sha256').update(b.isbn).digest()[0]%6;
   const added=Math.max(0,target-before);
   if(apply&&added){
    const code=await library.ensureBookCode(b.id);
    let number=(await db.one('SELECT COALESCE(MAX(number),0) AS n FROM copies WHERE book_id=?',b.id)).n+1;
    for(let i=0;i<added;i++,number++)await db.run('INSERT INTO copies(book_id,number,inventory) VALUES(?,?,?)',b.id,number,`${code}-${String(number).padStart(3,'0')}`);
   }
   items.push({id:b.id,isbn:b.isbn,before,added,after:before+added});
  }
  if(apply&&items.some(x=>x.added)){
   await library.reconcile();
   await db.run('INSERT INTO audit(actor_id,message,created_at) VALUES(?,?,?)',null,`Додано ${items.reduce((n,x)=>n+x.added,0)} тестових примірників демонстраційного каталогу`,new Date().toISOString());
   await db.changed();
  }
  return {mode:apply?'apply':'dry-run',items};
 },{lock:apply,readOnly:!apply});
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 let db;
 try{
  const [file,mode]=process.argv.slice(2);
  if(!file||!['--dry-run','--apply'].includes(mode))throw new Error('Використання: node scripts/stock-demo-books.mjs <звіт імпорту.json> --dry-run|--apply');
  const doc=JSON.parse(await readFile(file,'utf8')),config=await configuration();
  db=await Database.open({databaseUrl:config.databaseUrl,dataDir:config.databasePath});
  const mail=new AccountMail(db,{key:config.key,origin:config.origin,mode:config.mailMode,smtpUrl:config.smtpUrl,from:config.mailFrom});
  console.log(JSON.stringify(await stockDemoBooks(db,doc.inserted,{apply:mode==='--apply',mail})));
 }catch(error){console.error(error.message);process.exitCode=1;}finally{await db?.close();}
}
