import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {Database} from '../database.mjs';
import {FrontendLibrary} from '../frontend-library.mjs';

test('external PostgreSQL: independent connections enforce issue, reservation and renewal limits', {skip:!process.env.TEST_DATABASE_URL},async()=>{
 const url=new URL(process.env.TEST_DATABASE_URL),admin=new pg.Pool({connectionString:String(url)}),schema='libflow_test_'+randomUUID().replaceAll('-','');let a,b;
 try{
  await admin.query(`CREATE SCHEMA ${schema}`);
  url.searchParams.set('options',`-c search_path=${schema},public`);
  a=await Database.open({databaseUrl:String(url)});const first=new FrontendLibrary(a);await first.initialize({seed:true});
  b=await Database.open({databaseUrl:String(url)});const second=new FrontendLibrary(b);await second.initialize();
  await first.act(99,'issue',{readerId:1,bookId:2});
  const issues=await Promise.allSettled([first.act(99,'issue',{readerId:1,bookId:3}),second.act(99,'issue',{readerId:1,bookId:4})]);assert.equal(issues.filter(x=>x.status==='fulfilled').length,1);
  const reserves=await Promise.allSettled([first.act(3,'reserve',{bookId:5}),second.act(3,'reserve',{bookId:6})]);assert.equal(reserves.filter(x=>x.status==='fulfilled').length,1);
  const loans=(await first.state(1)).loans;
  const renews=await Promise.allSettled([first.act(1,'renew',{loanId:loans[0].id}),second.act(1,'renew',{loanId:loans[1].id})]);assert.equal(renews.filter(x=>x.status==='fulfilled').length,1);
  await first.act(4,'reserve',{bookId:1});await Promise.all([first.refresh(),second.refresh()]);await first.act(99,'return',{loanId:1});
  assert.equal((await second.state(4)).reservations[0].status,'ready_for_pickup');
 }finally{
  await a?.close();await b?.close();
  // Only the randomly named schema created by this test is removed.
  if(/^libflow_test_[a-f0-9]{32}$/.test(schema))await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await admin.end();
 }
});
