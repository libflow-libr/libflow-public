import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,readdir,rename,stat,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createGzip,createGunzip} from 'node:zlib';
import {createInterface} from 'node:readline';
const tables=['settings','users','profiles','categories','authors','books','book_authors','book_details','copies','withdrawals','loans','renewals','reservations','notifications','notification_reads','wishlist','audit','loan_reminders','accounts','sessions','one_time_tokens','oauth_identities','oauth_flows','account_email','outbox','idempotency','rate_limits','metadata'];
export async function backup(db,directory){
 await mkdir(directory,{recursive:true});
 const filename=join(directory,`libflow-${new Date().toISOString().replaceAll(':','-')}.jsonl.gz`),temp=filename+'.tmp';
 try{
  await db.transaction(async()=>{
   async function* rows(){
    yield JSON.stringify({format:'libflow-backup',version:1,tables})+'\n';
    const counts={};
    for(const table of tables){
     let offset=0;
     for(;;){const chunk=await db.all(`SELECT * FROM ${table} ORDER BY 1 LIMIT 500 OFFSET ?`,offset);if(!chunk.length)break;for(const row of chunk)yield JSON.stringify({table,row})+'\n';offset+=chunk.length;}
     counts[table]=offset;
    }
    yield JSON.stringify({complete:true,counts})+'\n';
   }
   await pipeline(Readable.from(rows()),createGzip(),createWriteStream(temp,{flags:'wx',mode:0o600}));
  },{lock:false,readOnly:true});
  await rename(temp,filename);return filename;
 }catch(e){await unlink(temp).catch(()=>{});throw e;}
}
export async function restore(db,filename){
 return db.transaction(async()=>{
  for(const table of tables)if(await db.one(`SELECT * FROM ${table} LIMIT 1`))throw new Error('Restore requires an empty target database. Existing data will not be overwritten.');
  const source=createReadStream(filename),unzip=createGunzip();
  const lines=createInterface({input:unzip,crlfDelay:Infinity});let header=false,complete=false,sequencesReady=false;const counts=Object.fromEntries(tables.map(t=>[t,0]));
  unzip.on('error',()=>lines.close());
  const transfer=pipeline(source,unzip);transfer.catch(()=>{});
  const columnCache=new Map();
  try{
   for await(const line of lines){
    const item=JSON.parse(line);
    if(!header){if(item.format!=='libflow-backup'||item.version!==1)throw new Error('Unsupported backup');header=true;continue;}
    if(complete)throw new Error('Unexpected data after backup footer');
    if(item.complete){for(const table of tables)if(item.counts?.[table]!==counts[table])throw new Error('Backup count mismatch');complete=true;continue;}
    if(!tables.includes(item.table)||!item.row||typeof item.row!=='object')throw new Error('Invalid backup');
    if(item.table==='books'&&!sequencesReady){await db.resetSequences();sequencesReady=true;}
    if(!columnCache.has(item.table))columnCache.set(item.table,new Set((await db.all('SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=?',item.table)).map(c=>c.column_name)));
    const columns=Object.keys(item.row),allowed=columnCache.get(item.table);
    if(columns.some(c=>!allowed.has(c)))throw new Error('Unknown backup column');
    await db.run(`INSERT INTO ${item.table}(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})${item.table==='book_authors'?' ON CONFLICT DO NOTHING':''}`,...columns.map(c=>item.row[c]));counts[item.table]++;
   }
   await transfer;if(!complete)throw new Error('Incomplete backup');await db.resetSequences();return counts;
  }finally{lines.close();source.destroy();unzip.destroy();}
 },{lock:false});
}
const checks=new WeakMap();
export async function scheduledBackup(db,config){
 const now=Date.now();if(now-(checks.get(db)??0)<60000)return;checks.set(db,now);
 const last=await db.one("SELECT value FROM metadata WHERE key='last_backup'");
 if(last&&now-Number(last.value)<86400000)return;
 await backup(db,config.backupDirectory);
 await db.run("INSERT INTO metadata VALUES('last_backup',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",String(now));
 for(const name of await readdir(config.backupDirectory))if(/^libflow-.*\.jsonl\.gz$/.test(name)){
  const path=join(config.backupDirectory,name);if(now-(await stat(path)).mtimeMs>30*86400000)await unlink(path);
 }
}
