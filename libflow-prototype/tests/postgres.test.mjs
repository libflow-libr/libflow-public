import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../database.mjs';
import {FrontendLibrary} from '../frontend-library.mjs';
import {fixtureDatabaseOptions} from './test-database.mjs';

test('external PostgreSQL: independent connections enforce issue, reservation and renewal limits', {skip:!process.env.TEST_DATABASE_URL},async t=>{
 const options=await fixtureDatabaseOptions(t);let a,b;
 try{
  a=await Database.open(options);const first=new FrontendLibrary(a);await first.initialize({seed:true});
  b=await Database.open(options);const second=new FrontendLibrary(b);await second.initialize();
  await first.act(99,'issue',{readerId:1,bookId:2});
  const issues=await Promise.allSettled([first.act(99,'issue',{readerId:1,bookId:3}),second.act(99,'issue',{readerId:1,bookId:4})]);assert.equal(issues.filter(x=>x.status==='fulfilled').length,1);
  const reserves=await Promise.allSettled([first.act(3,'reserve',{bookId:5}),second.act(3,'reserve',{bookId:6})]);assert.equal(reserves.filter(x=>x.status==='fulfilled').length,1);
  const loans=(await first.state(1)).loans;
  const renews=await Promise.allSettled([first.act(1,'renew',{loanId:loans[0].id}),second.act(1,'renew',{loanId:loans[1].id})]);assert.equal(renews.filter(x=>x.status==='fulfilled').length,1);
  await first.act(4,'reserve',{bookId:1});await Promise.all([first.refresh(),second.refresh()]);await first.act(99,'return',{loanId:1});
  assert.equal((await second.state(4)).reservations[0].status,'ready_for_pickup');
 }finally{
  try{await a?.close();}finally{await b?.close();}
 }
});
