import {randomUUID} from 'node:crypto';
import pg from 'pg';

export async function fixtureDatabaseOptions(t) {
 if(!process.env.TEST_DATABASE_URL)return {dataDir:':memory:'};

 const url=new URL(process.env.TEST_DATABASE_URL);
 const schema='libflow_test_'+randomUUID().replaceAll('-','');
 const admin=new pg.Client({connectionString:url.href,connectionTimeoutMillis:5000});
 await admin.connect();
 t.after(async()=>{
  try{await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);}
  finally{await admin.end();}
 });

 // Share the search extension across fixtures and serialize its first installation.
 try{
  await admin.query(`
   BEGIN;
   SELECT pg_advisory_xact_lock(hashtext('libflow:test:pg_trgm'));
   CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
   CREATE SCHEMA ${schema};
   COMMIT;
  `);
 }catch(error){
  await admin.query('ROLLBACK');
  throw error;
 }
 const options=[url.searchParams.get('options'),`-c search_path=${schema},public`].filter(Boolean);
 url.searchParams.set('options',options.join(' '));
 return {databaseUrl:url.href,dataDir:':memory:'};
}
