import {AsyncLocalStorage} from 'node:async_hooks';
import {readFile, readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {pg_trgm} from '@electric-sql/pglite/contrib/pg_trgm';
import pg from 'pg';
import lockfile from 'proper-lockfile';
import {mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';

// All IDs and counts in this application are bounded to safe JS integers.
pg.types.setTypeParser(20,v=>Number(v));
const serialTables=new Set(['users','books','copies','loans','renewals','reservations','notifications','audit','account_email','outbox','categories','authors']);
function sqlParams(sql) {
 let i=0;
 // Placeholders are replaced outside quoted SQL literals only.
 return sql.replace(/'(?:''|[^'])*'|\?/g,s=>s==='?'?'$'+(++i):s);
}
export class Database {
 constructor(client,embedded=false){this.client=client;this.embedded=embedded;this.context=new AsyncLocalStorage();}
 static async open({databaseUrl, dataDir}={}){
  let release;
  if(!databaseUrl&&dataDir&&dataDir!==':memory:'){
   await mkdir(dirname(dataDir),{recursive:true});
   try{release=await lockfile.lock(dataDir,{realpath:false,stale:30000,update:10000});}
   catch(e){if(e.code==='ELOCKED')throw new Error('База вже відкрита іншим процесом LibFlow. Зупиніть сервер перед службовою командою. Після аварії зачекайте 30 секунд.');throw e;}
  }
  const client=databaseUrl ? new pg.Pool({connectionString:databaseUrl,max:10,connectionTimeoutMillis:5000}) : new PGlite({dataDir:dataDir===':memory:'?undefined:dataDir,extensions:{pg_trgm}});
  const db=new Database(client,!databaseUrl);
  db.release=release;
  try{if(db.embedded)await client.waitReady;await db.migrate();return db;}catch(e){await db.close();throw e;}
 }
 async query(sql,params=[]){return (this.context.getStore()??this.client).query(sqlParams(sql),params);}
 async all(sql,...params){const result=await this.query(sql,params);return result.rows;}
 async one(sql,...params){return (await this.all(sql,...params))[0];}
 async run(sql,...params){
  const ignore=/INSERT OR IGNORE/i.test(sql);sql=sql.replace(/INSERT OR IGNORE/i,'INSERT');
  if(ignore)sql+=' ON CONFLICT DO NOTHING';
  const table=sql.match(/^\s*INSERT INTO (\w+)/i)?.[1];
  if(serialTables.has(table)&&! /\bRETURNING\b/i.test(sql))sql+=' RETURNING id';
  const r=await this.query(sql,params);
  return {changes:r.rowCount??r.affectedRows??0,lastInsertRowid:r.rows?.[0]?.id};
 }
 async exec(sql){const tx=this.context.getStore()??this.client;return this.embedded?tx.exec(sql):tx.query(sql);}
 async transaction(fn,{lock=true,readOnly=false}={}){
  if(this.context.getStore())return fn();
  const run=async tx=>this.context.run(tx,async()=>{
   // One library: a single gate gives a consistent order across circulation,
   // calendar, account changes and workers, including multiple API processes.
   if(lock)await tx.query('SELECT id FROM settings WHERE id=1 FOR UPDATE');
   return fn();
  });
  if(this.embedded)return this.client.transaction(run);
  const tx=await this.client.connect();
  try{await tx.query(readOnly?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');const result=await run(tx);await tx.query('COMMIT');return result;}
  catch(e){await tx.query('ROLLBACK');throw e;}finally{tx.release();}
 }
 async revision(){return (await this.one('SELECT coalesce(max(id),0) AS n FROM outbox')).n;}
 async resetSequences(){for(const table of serialTables)await this.query(`SELECT setval(pg_get_serial_sequence('${table}','id'),coalesce(max(id),1),max(id) IS NOT NULL) FROM ${table}`);}
 async changed(){await this.run('INSERT INTO outbox(created_at) VALUES(?)',Date.now());}
 async migrate(){
  await this.exec('CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY,applied_at text NOT NULL)');
  const dir=new URL('./migrations/',import.meta.url);
  for(const name of (await readdir(dir)).filter(x=>x.endsWith('.sql')).sort()){
   await this.transaction(async()=>{
    if(!this.embedded)await this.query('LOCK TABLE schema_migrations IN EXCLUSIVE MODE');
    if(await this.one('SELECT name FROM schema_migrations WHERE name=?',name))return;
    await this.exec(await readFile(new URL(name,dir),'utf8'));
    await this.run('INSERT INTO schema_migrations VALUES(?,?)',name,new Date().toISOString());
   },{lock:false});
  }
 }
 async close(){try{await (this.embedded?this.client.close():this.client.end());}finally{await this.release?.();this.release=null;}}
}
