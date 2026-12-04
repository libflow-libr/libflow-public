import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
const tables=['settings','users','profiles','books','book_details','copies','withdrawals','loans','renewals','reservations','notifications','notification_reads','wishlist','audit','loan_reminders'];
export async function importSqlite(db,filename){
 if(!filename||!existsSync(filename)||await db.one("SELECT key FROM metadata WHERE key='sqlite_import'"))return false;
 const sqlite=new DatabaseSync(filename,{readOnly:true});
 try{return await db.transaction(async()=>{
  if(await db.one('SELECT id FROM users LIMIT 1') || await db.one('SELECT id FROM settings'))throw new Error('Import requires an empty PostgreSQL database. SQLite source is unchanged.');
  for(const table of tables){
   if(!sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table))continue;
   const allowed=new Set((await db.all('SELECT column_name FROM information_schema.columns WHERE table_schema=? AND table_name=?','public',table)).map(x=>x.column_name));
   for(const row of sqlite.prepare(`SELECT * FROM ${table}`).all()){
    const columns=Object.keys(row).filter(c=>allowed.has(c));
    if(table==='settings'){const s=JSON.parse(row.value);s.demoNow=null;row.value=JSON.stringify(s);}
    await db.run(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`,...columns.map(c=>row[c]));
   }
  }
  await db.resetSequences();
  await db.run("INSERT INTO metadata VALUES('sqlite_import',?)",new Date().toISOString());
  return true;
 },{lock:false});}finally{sqlite.close();}
}
