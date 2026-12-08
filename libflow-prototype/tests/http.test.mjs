import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {Configuration} from 'openid-client';
import {createApplication} from '../server.mjs';
import {page,bookForm} from '../public/views.js';
import {addDays} from '../library.mjs';
import {fixtureDatabaseOptions} from './test-database.mjs';
const password='Library test password 123!';
async function fixture(t,options={}){
 const messages=[];
 const app=await createApplication({databasePath:':memory:',seed:true,key:Buffer.alloc(32),backups:false,mailSender:async m=>{messages.push(m);},...options});
 app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
 const base=`http://127.0.0.1:${app.server.address().port}`;
 function browser(){
  const b={cookie:'',csrf:'',state:null};
  b.request=async(path,body,headers={})=>{
   const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Cookie:b.cookie,Origin:base,'Content-Type':'application/json','X-CSRF-Token':b.csrf,...headers},body:body===undefined?undefined:JSON.stringify(body)});
   if(r.headers.get('set-cookie'))b.cookie=r.headers.get('set-cookie').split(';')[0];
   const data=await r.json();if(data.auth||data.state){b.state=data.state??data;b.csrf=b.state.auth.csrf;}return {status:r.status,data,headers:r.headers};
  };
  b.auth=(a,data)=>b.request('/api/auth/'+a,data);
  b.action=(action,payload={},key=randomUUID())=>b.request('/api/action',{action,payload},{'Idempotency-Key':key});return b;
 }
 async function account(n){
  const b=browser();await b.request('/api/state');
  assert.equal((await b.auth('register',{name:'Читач '+n,email:`test${n}@example.test`,phone:`+3801234500${String(n).padStart(2,'0')}`,password})).status,200);return b;
 }
 const tokenFor=async(b,kind='verify')=>{const row=await app.db.one('SELECT id,payload FROM account_email WHERE user_id=? AND kind=? ORDER BY id DESC LIMIT 1',b.state.account.id,kind);const link=row.payload?app.mail.decrypt(row.payload):messages.find(m=>m.messageId.includes(`-${row.id}@`)).text.match(/http[^\s]+/)[0];return new URL(link.split('#/')[1],'https://unused.test/').searchParams.get('token');};
 const activate=async b=>{assert.equal((await b.auth('verify',{token:await tokenFor(b)})).status,200);return b;};
 const admin=async()=>{
  await app.auth.bootstrap({name:'Бібліотекар',email:'admin@example.test',phone:'+380123459999',password});
  const b=browser();await b.request('/api/state');assert.equal((await b.auth('login',{email:'admin@example.test',password})).status,200);return b;
 };
 return {app,base,browser,account,tokenFor,activate,admin,messages};
}
async function flushMail(app){while(app.mail.running)await new Promise(r=>setTimeout(r,20));await app.mail.deliver();}
test('Google linking confirms the password and joins the existing reader only after matching verified email',async t=>{
 const f=await fixture(t,{...await fixtureDatabaseOptions(t),googleClientId:'test-client',googleClientSecret:'test-secret'});
 const reader=await f.activate(await f.account(71)),other=await f.activate(await f.account(72));
 const id=reader.state.account.id,email=reader.state.account.email,subject='google-link-test';
 const auth=f.app.auth;
 auth.oidcConfig=new Configuration({issuer:'https://accounts.google.com',authorization_endpoint:'https://accounts.google.com/o/oauth2/v2/auth'},auth.googleClientId,auth.googleClientSecret);
 auth.googleClaims=async url=>{
  const code=url.searchParams.get('code');
  if(code==='new-reader')return {sub:'new-reader',email:'new-reader@example.test',email_verified:true};
  return {sub:subject,email:['mismatch','changed'].includes(code)?other.state.account.email:email,email_verified:code!=='unverified'};
 };
 const begin=async b=>{
  const r=await fetch(f.base+'/api/auth/google/link',{method:'POST',headers:{Cookie:b.cookie,Origin:f.base,'X-CSRF-Token':b.csrf,'Content-Type':'application/json'},body:JSON.stringify({currentPassword:password})});
  assert.equal(r.status,200);
  const url=new URL((await r.json()).url);
  assert.equal(url.hostname,'accounts.google.com');assert.equal(url.searchParams.get('prompt'),'select_account');
  return {state:url.searchParams.get('state'),cookie:r.headers.getSetCookie()[0].split(';')[0]};
 };
 const finish=(flow,b,parameters)=>fetch(f.base+'/api/auth/google/callback?'+new URLSearchParams({state:flow.state,...parameters}),{redirect:'manual',headers:{Cookie:[b?.cookie,flow.cookie].filter(Boolean).join('; ')}});
 const login=async(code='matched')=>{
  const r=await fetch(f.base+'/api/auth/google',{redirect:'manual'});
  assert.equal(r.status,302);
  return finish({state:new URL(r.headers.get('location')).searchParams.get('state'),cookie:r.headers.getSetCookie()[0].split(';')[0]},null,{code});
 };

 assert.equal((await reader.auth('google/link',{currentPassword:'wrong password'})).status,403);
 assert.equal((await reader.request('/api/auth/google/link',{currentPassword:password},{'X-CSRF-Token':''})).status,403);
 const guest=f.browser();await guest.request('/api/state');
 assert.equal((await guest.auth('google/link',{currentPassword:password})).status,401);
 assert.equal((await login()).headers.get('location'),'/#/login?googleLink=email-in-use');
 assert.equal((await finish(await begin(reader),reader,{code:'mismatch'})).headers.get('location'),'/#/profile?googleLink=email-mismatch');
 assert.equal((await finish(await begin(other),other,{code:'unverified'})).headers.get('location'),'/#/profile?googleLink=email-unverified');
 assert.equal((await finish(await begin(reader),reader,{error:'access_denied'})).headers.get('location'),'/#/profile?googleLink=cancelled');
 assert.equal((await finish(await begin(reader),other,{code:'matched'})).headers.get('location'),'/#/login?googleLink=expired');
 assert.equal((await reader.action('wishlist',{bookId:2})).status,200);
 const before=(await reader.request('/api/state')).data;
 assert.equal(before.account.googleLinked,false);
 assert.match(page(before,'profile',new URLSearchParams()),/data-action="link-google"/);

 const flow=await begin(reader),result=await finish(flow,reader,{code:'matched'});
 assert.equal(result.status,303);assert.equal(result.headers.get('location'),'/#/profile');
 assert.ok(result.headers.getSetCookie().every(cookie=>!cookie.startsWith('libflow=')));
 assert.equal((await finish(flow,reader,{code:'matched'})).status,400);
 const after=(await reader.request('/api/state')).data;
 assert.equal(after.account.googleLinked,true);assert.equal(after.account.id,id);
 assert.match(page(after,'profile',new URLSearchParams()),/Google-акаунт прив’язано/);
 assert.doesNotMatch(page(after,'profile',new URLSearchParams()),/data-action="link-google"/);
 assert.equal((await reader.auth('google/link',{currentPassword:password})).status,409);
 assert.equal((await finish(await begin(other),other,{code:'changed'})).headers.get('location'),'/#/profile?googleLink=conflict');

 const google=await login('changed');assert.equal(google.status,303);assert.equal(google.headers.get('location'),'/#/catalog');
 guest.cookie=google.headers.getSetCookie().find(cookie=>cookie.startsWith('libflow=')).split(';')[0];
 const signedIn=(await guest.request('/api/state')).data;
 assert.deepEqual(signedIn.account,after.account);assert.deepEqual(signedIn.wishlist,[2]);
 assert.equal((await guest.auth('login',{email,password})).status,200);
 assert.equal((await login('new-reader')).headers.get('location'),'/#/complete');
});
test('circulation email covers issue, renewal, reservation readiness, reminders, return and skips obsolete holds',async t=>{
 const f=await fixture(t),reader=await f.activate(await f.account(51)),waiting=await f.activate(await f.account(52)),stale=await f.activate(await f.account(53)),admin=await f.admin();
 await flushMail(f.app);f.messages.length=0;
 const find=(email,text)=>f.messages.find(m=>m.to===email&&m.subject.includes(text));
 const readerId=reader.state.account.id;
 f.app.mail.running=true;
 try{
  assert.equal((await admin.action('issue',{readerId,bookId:2,days:14})).status,200);
  const loan=await f.app.db.one('SELECT id,due_date FROM loans WHERE user_id=? AND returned_at IS NULL',readerId);
  const queued=await f.app.db.one("SELECT payload FROM account_email WHERE user_id=? AND kind='circulation' AND sent_at IS NULL",readerId);
  assert.ok(queued?.payload);assert.ok(!queued.payload.includes(loan.due_date));
  f.app.mail.running=false;await flushMail(f.app);
  assert.match(find('test51@example.test','Книгу видано')?.text??'',new RegExp(loan.due_date.split('-').reverse().join('\\.')));
  f.app.mail.running=true;assert.equal((await reader.action('renew',{loanId:loan.id})).status,200);f.app.mail.running=false;await flushMail(f.app);
  assert.match(find('test51@example.test','Строк продовжено')?.text??'',new RegExp(addDays(loan.due_date,7).split('-').reverse().join('\\.')));
  f.app.mail.running=true;assert.equal((await waiting.action('reserve',{bookId:3})).status,200);f.app.mail.running=false;await flushMail(f.app);
  assert.match(find('test52@example.test','готова до отримання')?.text??'',/Заберіть її до/);
  f.app.mail.running=true;assert.equal((await stale.action('reserve',{bookId:4})).status,200);
  const hold=await f.app.db.one("SELECT id FROM reservations WHERE user_id=? AND status='ready_for_pickup'",stale.state.account.id);
  assert.equal((await stale.action('cancel',{reservationId:hold.id})).status,200);
  f.app.mail.running=false;await flushMail(f.app);assert.equal(find('test53@example.test','готова до отримання'),undefined);
  const today=await f.app.library.today(),due=addDays(today,2);
  f.app.mail.running=true;await f.app.db.run('UPDATE loans SET due_date=? WHERE id=?',due,loan.id);await f.app.library.refresh();await f.app.library.refresh();
  f.app.mail.running=false;await flushMail(f.app);
  assert.equal(f.messages.filter(m=>m.to==='test51@example.test'&&m.subject.includes('Нагадування про повернення')).length,1);
  f.app.mail.running=true;await f.app.db.run('UPDATE loans SET due_date=? WHERE id=?',addDays(today,-1),loan.id);await f.app.library.refresh();
  f.app.mail.running=false;await flushMail(f.app);assert.ok(find('test51@example.test','Прострочено повернення'));
  f.app.mail.running=true;assert.equal((await admin.action('return',{loanId:loan.id})).status,200);f.app.mail.running=false;await flushMail(f.app);
  assert.ok(find('test51@example.test','Книгу повернуто'));
 }finally{f.app.mail.running=false;}
});
test('circulation email is transactional and retries delivery without undoing the issue',async t=>{
 const f=await fixture(t),reader=await f.activate(await f.account(54)),admin=await f.admin();await flushMail(f.app);
 const id=reader.state.account.id,enqueue=f.app.mail.enqueueNotice;
 f.app.mail.enqueueNotice=async()=>{throw new Error('injected queue failure');};
 try{assert.equal((await admin.action('issue',{readerId:id,bookId:2})).status,500);}
 finally{f.app.mail.enqueueNotice=enqueue;}
 assert.equal(await f.app.db.one('SELECT id FROM loans WHERE user_id=? AND returned_at IS NULL',id),undefined);
 f.app.mail.running=true;assert.equal((await admin.action('issue',{readerId:id,bookId:2})).status,200);f.app.mail.running=false;
 const original=f.app.mail.sender;f.app.mail.sender=async()=>{throw new Error('simulated SMTP outage');};
 try{await flushMail(f.app);}finally{f.app.mail.sender=original;}
 const row=await f.app.db.one("SELECT * FROM account_email WHERE user_id=? AND kind='circulation' AND sent_at IS NULL",id);
 assert.equal(row.attempts,1);assert.ok(row.payload);
 await f.app.db.run('UPDATE account_email SET next_attempt=0 WHERE id=?',row.id);await flushMail(f.app);
 assert.equal((await f.app.db.one('SELECT payload FROM account_email WHERE id=?',row.id)).payload,null);
 assert.ok(f.messages.some(m=>m.to==='test54@example.test'&&m.subject.includes('Книгу видано')));
});
test('circulation email skips stale due dates and old addresses before sending',async t=>{
 const f=await fixture(t),reader=await f.activate(await f.account(55)),other=await f.activate(await f.account(56)),admin=await f.admin();await flushMail(f.app);f.messages.length=0;
 f.app.mail.running=true;
 try{
  assert.equal((await admin.action('issue',{readerId:reader.state.account.id,bookId:2})).status,200);
  const loan=await f.app.db.one('SELECT id FROM loans WHERE user_id=? AND returned_at IS NULL',reader.state.account.id);
  assert.equal((await reader.action('renew',{loanId:loan.id})).status,200);
  assert.equal((await admin.action('issue',{readerId:other.state.account.id,bookId:3})).status,200);
  await f.app.db.run('UPDATE profiles SET email=? WHERE user_id=?','new55@example.test',other.state.account.id);
  f.app.mail.running=false;await flushMail(f.app);
  assert.ok(!f.messages.some(m=>m.to==='test55@example.test'&&m.subject.includes('Книгу видано')));
  assert.ok(f.messages.some(m=>m.to==='test55@example.test'&&m.subject.includes('Строк продовжено')));
  assert.ok(!f.messages.some(m=>m.to==='test56@example.test'&&m.subject.includes('Книгу видано')));
 }finally{f.app.mail.running=false;}
});
test('real registration requires phone/email; passwords hashed; no demo identity or public role escalation',async t=>{
 const f=await fixture(t),b=f.browser();await b.request('/api/state');
 assert.equal((await b.auth('register',{name:'Reader',email:'invalid@example.test',password})).status,400);
 const reader=await f.account(1);assert.equal(reader.state.actor.role,'guest');assert.equal(reader.state.account.complete,false);
 const confirmationPage=page(reader.state,'registration-pending',new URLSearchParams());
 assert.match(confirmationPage,/ОБЛІКОВИЙ ЗАПИС СТВОРЕНО/);assert.match(confirmationPage,/test1@example\.test/);assert.match(confirmationPage,/#\/verify/);assert.doesNotMatch(confirmationPage,/id="auth-form"/);
 assert.equal((await reader.action('reserve',{bookId:2})).status,403);
 const raw=await f.tokenFor(reader);await f.activate(reader);
 assert.match(page(reader.state,'registration-pending',new URLSearchParams()),/Пошту підтверджено/);
 assert.equal(reader.state.actor.role,'reader');assert.equal((await reader.auth('verify',{token:raw})).status,400);
 const hash=(await f.app.db.one('SELECT password_hash FROM accounts WHERE user_id=?',reader.state.account.id)).password_hash;
 assert.match(hash,/^\$argon2id\$/);assert.ok(!hash.includes(password));
 assert.equal((await reader.request('/api/action',{action:'issue',payload:{readerId:reader.state.account.id,bookId:2}},{'X-Demo-User':'99','Idempotency-Key':randomUUID()})).status,403);
 assert.equal((await b.request('/api/state',undefined,{'X-Demo-User':'99'})).data.actor.role,'guest');
 const extra=await b.auth('register',{name:'Fake admin',email:'fake@example.test',phone:'+380123456777',password,role:'librarian'});
 assert.equal(extra.status,200);assert.equal((await f.app.db.one('SELECT role FROM users WHERE id=?',b.state.account.id)).role,'reader');
 assert.equal((await b.auth('register',{name:'Another',email:'TEST1@EXAMPLE.TEST',phone:'+380123456778',password})).status,409);
});
test('categories persist independently, require librarian access, and cannot be removed while books use them',async t=>{
 const f=await fixture(t),admin=await f.admin(),reader=await f.activate(await f.account(41));
 assert.equal((await reader.action('category-add',{name:'Наука'})).status,403);
 assert.equal((await admin.action('category-add',{name:'   '})).status,400);
 const added=await admin.action('category-add',{name:'  Наука  '});assert.equal(added.status,200);assert.ok(added.data.state.categories.includes('Наука'));
 assert.equal((await admin.action('category-add',{name:'наука'})).status,409);
 const guest=f.browser();assert.ok((await guest.request('/api/state')).data.categories.includes('Наука'));
 assert.match(page(added.data.state,'catalog',new URLSearchParams()),/select data-filter="category"/);
 assert.match(bookForm(added.data.state),/<option value="Наука"/);
 const data={title:'Наукова книга',author:'Автор',isbn:'9780000000088',category:'Наука',count:1};
 assert.equal((await admin.action('book',{...data,category:'Невідома'})).status,400);
 const created=await admin.action('book',data);assert.equal(created.status,200);
 const book=created.data.state.books.find(b=>b.isbn===data.isbn);assert.ok(book);
 assert.equal((await admin.action('category-delete',{name:'Наука'})).status,409);
 assert.equal((await reader.action('category-delete',{name:'Наука'})).status,403);
 assert.equal((await admin.action('book',{...data,id:book.id,category:'Українська література',count:0})).status,200);
 const removed=await admin.action('category-delete',{name:'Наука'});assert.equal(removed.status,200);assert.ok(!removed.data.state.categories.includes('Наука'));
 assert.equal((await admin.action('category-delete',{name:'Наука'})).status,404);
 assert.equal((await f.app.db.one('SELECT category FROM books WHERE id=?',book.id)).category,'Українська література');
});
test('cookie sessions, CSRF, origin, logout, one-time reset and current-password change',async t=>{
 const f=await fixture(t),b=await f.activate(await f.account(2));const oldCookie=b.cookie,oldCsrf=b.csrf;
 assert.match((await b.request('/api/health')).data.status,/ok/);
 assert.equal((await b.request('/api/action',{action:'reserve',payload:{bookId:2}},{'X-CSRF-Token':'bad','Idempotency-Key':randomUUID()})).status,403);
 assert.equal((await b.request('/api/action',{action:'reserve',payload:{bookId:2}},{Origin:'https://evil.test','Idempotency-Key':randomUUID()})).status,403);
 await b.auth('logout',{});
 const stolen=f.browser();stolen.cookie=oldCookie;stolen.csrf=oldCsrf;assert.equal((await stolen.action('reserve',{bookId:2})).status,403);
 assert.equal((await b.auth('login',{email:'test2@example.test',password:'incorrect'})).status,401);
 assert.equal((await b.auth('login',{email:'test2@example.test',password})).status,200);
 assert.equal((await b.auth('password',{currentPassword:'incorrect',password:'New secure password 123!'})).status,403);
 const id=b.state.account.id;await b.auth('forgot',{email:'test2@example.test'});const reset=await f.tokenFor(b,'reset');
 await b.auth('reset',{token:reset,password:'New secure password 123!'});assert.equal(b.state.account,null);
 assert.equal((await b.auth('reset',{token:reset,password})).status,400);
 assert.equal((await b.auth('login',{email:'test2@example.test',password})).status,401);
 assert.equal((await b.auth('login',{email:'test2@example.test',password:'New secure password 123!'})).status,200);
 await b.auth('password',{currentPassword:'New secure password 123!',password:'Third secure password 123!'});
 assert.equal((await f.app.db.one('SELECT count(*) AS n FROM sessions WHERE user_id=?',id)).n,0);
});
test('reader deletion requires their password and returned books, revokes access, and advances the queue',async t=>{
 const f=await fixture(t),first=await f.activate(await f.account(31)),next=await f.activate(await f.account(32)),admin=await f.admin();
 const id=first.state.account.id,secondSession=f.browser();await secondSession.request('/api/state');
 assert.equal((await secondSession.auth('login',{email:'test31@example.test',password})).status,200);
 assert.equal((await first.action('reserve',{bookId:3})).status,200);
 assert.equal((await next.action('reserve',{bookId:3})).status,200);
 assert.equal((await first.action('wishlist',{bookId:2})).status,200);
 assert.equal((await admin.action('issue',{readerId:id,bookId:5,days:14})).status,200);
 const loan=await f.app.db.one('SELECT id FROM loans WHERE user_id=? AND returned_at IS NULL',id);
 assert.equal((await first.auth('delete-account',{currentPassword:'wrong password'})).status,403);
 assert.equal((await first.auth('delete-account',{currentPassword:password})).status,409);
 assert.equal((await f.app.db.one("SELECT status FROM reservations WHERE user_id=? AND book_id=3",id)).status,'ready_for_pickup');
 assert.equal((await admin.auth('delete-account',{currentPassword:password})).status,403);
 assert.equal((await admin.action('return',{loanId:loan.id})).status,200);
 const deleted=await first.auth('delete-account',{currentPassword:password});assert.equal(deleted.status,200);assert.equal(deleted.data.state.account,null);
 assert.equal((await f.app.db.one('SELECT status FROM reservations WHERE user_id=? AND book_id=3',id)).status,'cancelled');
 assert.equal((await f.app.db.one('SELECT status FROM reservations WHERE user_id=? AND book_id=3',next.state.account.id)).status,'ready_for_pickup');
 for(const table of ['accounts','profiles','sessions','one_time_tokens','oauth_identities','account_email','notifications','wishlist'])assert.equal(await f.app.db.one(`SELECT user_id FROM ${table} WHERE user_id=?`,id),undefined,table);
 assert.equal((await f.app.db.one('SELECT name FROM users WHERE id=?',id)).name,`Видалений читач #${id}`);
 assert.ok((await f.app.db.one('SELECT returned_at FROM loans WHERE id=?',loan.id)).returned_at);
 assert.equal((await secondSession.action('wishlist',{bookId:2})).status,403);
 const fresh=f.browser();await fresh.request('/api/state');assert.equal((await fresh.auth('login',{email:'test31@example.test',password})).status,401);
 assert.equal((await fresh.auth('register',{name:'Новий Читач',email:'test31@example.test',phone:'+380123450031',password})).status,200);
});
test('unverified reader can delete their own account and Google-only reader must first set a password',async t=>{
 const f=await fixture(t),reader=await f.account(33),id=reader.state.account.id;
 assert.equal((await reader.auth('delete-account',{currentPassword:password})).status,200);
 assert.equal(await f.app.db.one('SELECT user_id FROM accounts WHERE user_id=?',id),undefined);
 const gid=await f.app.auth.googleIdentity({sub:'delete-google-test',email:'google-delete@example.test',email_verified:true,name:'Google Reader'});
 const s=await f.app.auth.newSession(gid),google=f.browser();google.cookie='libflow='+s.raw;google.csrf=s.csrf;
 const result=await google.auth('delete-account',{currentPassword:password});assert.equal(result.status,400);assert.match(result.data.error,/встановіть пароль/);
});
test('reader deletion rolls back account removal and reservation cancellation on failure',async t=>{
 const f=await fixture(t),reader=await f.activate(await f.account(34));
 const id=reader.state.account.id;assert.equal((await reader.action('reserve',{bookId:3})).status,200);
 const audit=f.app.auth.audit;f.app.auth.audit=async()=>{throw new Error('injected failure');};
 try{assert.equal((await reader.auth('delete-account',{currentPassword:password})).status,500);}
 finally{f.app.auth.audit=audit;}
 assert.ok(await f.app.db.one('SELECT user_id FROM accounts WHERE user_id=?',id));
 assert.equal((await f.app.db.one('SELECT status FROM reservations WHERE user_id=?',id)).status,'ready_for_pickup');
 assert.equal((await reader.request('/api/state')).data.account.id,id);
});
test('concurrent reservations, idempotency replay, ownership, SSE revocation and transactional circulation',async t=>{
 const f=await fixture(t),a=await f.activate(await f.account(3)),b=await f.activate(await f.account(4)),staff=await f.admin();
 const stream=await fetch(f.base+'/api/events',{headers:{Cookie:a.cookie}}),reader=stream.body.getReader();
 assert.match(new TextDecoder().decode((await reader.read()).value),/retry/);
 const result=await Promise.all([a.action('reserve',{bookId:1}),a.action('reserve',{bookId:3})]);assert.deepEqual(result.map(r=>r.status).sort(),[200,409]);
 const hold=(await a.request('/api/state')).data.reservations[0];
 assert.equal((await b.action('cancel',{reservationId:hold.id})).status,403);
 await a.action('cancel',{reservationId:hold.id});
 const key=randomUUID();const repeated=await Promise.all([a.action('reserve',{bookId:2},key),a.action('reserve',{bookId:2},key)]);assert.deepEqual(repeated.map(r=>r.status),[200,200]);
 assert.equal((await a.action('reserve',{bookId:3},key)).status,409);
 assert.match(new TextDecoder().decode((await reader.read()).value),/event: change/);
 const issued=await staff.action('issue',{bookId:2,readerId:a.state.account.id});assert.equal(issued.status,200);
 const loan=(await a.request('/api/state')).data.loans[0],renewKey=randomUUID();
 assert.equal((await a.action('renew',{loanId:loan.id},renewKey)).status,200);
 const due=a.state.loans[0].due_date;await a.action('renew',{loanId:loan.id},renewKey);assert.equal(a.state.loans[0].due_date,due);
 assert.equal((await a.action('advance',{days:31})).status,403);assert.equal((await staff.action('reset')).status,403);
 await a.auth('logout',{});await f.app.worker();while(!(await reader.read()).done){}await reader.cancel();
 assert.equal((await fetch(f.base+'/api/health')).status,200);
});
test('contact email remains unchanged until confirmed; Google needs phone and never auto-links existing email',async t=>{
 const f=await fixture(t),b=await f.activate(await f.account(5));
 const id=b.state.account.id;
 assert.equal((await b.auth('profile',{name:'New name',email:'changed@example.test',phone:'+380123450005'})).status,200);
 assert.equal(b.state.account.email,'test5@example.test');
 await b.auth('verify',{token:await f.tokenFor(b,'email')});assert.equal(b.state.account.email,'changed@example.test');
 await assert.rejects(()=>f.app.auth.googleIdentity({sub:'collision',email:'changed@example.test',email_verified:true,name:'Google'}),/уже зареєстровано/);
 const gid=await f.app.auth.googleIdentity({sub:'unique-google',email:'google@example.test',email_verified:true,name:'Google Reader'});
 const s=await f.app.auth.newSession(gid);const google=f.browser();google.cookie='libflow='+s.raw;google.csrf=s.csrf;
 assert.equal((await google.action('reserve',{bookId:2})).status,403);
 const pending=(await google.request('/api/state?view=complete&compact=1&limit=0')).data;
 assert.equal(pending.account.id,gid);assert.equal(pending.actor.role,'guest');
 assert.deepEqual(pending.books,[]);assert.deepEqual(pending.copies,[]);
 const form=page(pending,'complete',new URLSearchParams());
 assert.match(form,/aria-describedby="auth-form-phone-hint"/);
 assert.match(form,/10–15 цифр\. Наприклад, \+380 67 123 45 67\./);
 const profile={name:'Google Reader',email:'google@example.test'};
 for(const phone of ['+380 12 A34 50 006','123456789','+1234567890123456','( - )']){
  const result=await google.auth('profile',{...profile,phone});
  assert.equal(result.status,400);assert.match(result.data.error,/Перевірте номер телефону/);
 }
 assert.equal((await google.request('/api/state')).data.account.phone,null);
 assert.equal((await google.request('/api/auth/profile?view=complete&compact=1',{...profile,phone:'00380 (12) 345-00-06'})).status,200);
 assert.equal(google.state.account.phone,'+380123450006');
 assert.equal(google.state.actor.id,gid);assert.deepEqual(google.state.books,[]);
 assert.equal(google.state.account.complete,true);assert.equal((await google.action('reserve',{bookId:2})).status,200);
 assert.equal((await b.auth('profile',{name:'New name',email:'changed@example.test',phone:'+380 12 345 00 06'})).status,409);
 assert.equal((await f.app.db.one('SELECT password_hash FROM accounts WHERE user_id=?',gid)).password_hash,null);
 assert.notEqual(id,gid);
});
test('server catalog, malformed cover, actual image decoding, search escaping and endpoint limits',async t=>{
 const f=await fixture(t),s=await f.admin();
 for(const path of ['/','/app.js','/views.js','/phone.js','/style.css'])assert.equal((await fetch(f.base+path)).status,200);
 const page=await s.request('/api/books?search=AAAF&limit=1');assert.equal(page.data.total,1);assert.equal(page.data.items[0].title,'Місто');
 const report=await s.request('/api/reports?from=2020-01-01&to=2030-01-01');assert.equal(report.data.issued,1);assert.equal(report.data.ranking[0].count,1);
 assert.equal((await s.request('/api/reports?from=2026-11-06&to=2026-11-01')).status,400);
 assert.equal((await s.request('/api/admin/health')).status,200);
 assert.equal((await s.request('/api/books?limit=101')).status,400);assert.equal((await s.request('/api/books?search=%25')).data.total,0);
 const b=s.state.books[0];assert.equal((await s.action('book',{...b,cover:'data:image/png;base64,aGVsbG8='})).status,400);
 const sharp=(await import('sharp')).default,png=await sharp({create:{width:8,height:8,channels:3,background:'#fff'}}).png().toBuffer();
 assert.equal((await s.action('book',{...b,cover:'data:image/png;base64,'+png.toString('base64')})).status,200);
 assert.match(s.state.books.find(x=>x.id===b.id).cover,/^data:image\/webp/);
});
test('compact catalogue paginates exactly and serves versioned thumbnails and covered books for the banner',async t=>{
 const f=await fixture(t),db=f.app.db;
 const empty=await f.browser().request('/api/hero-books');
 assert.deepEqual(empty.data.items,[]);
 const sharp=(await import('sharp')).default;
 const webp=async color=>'data:image/webp;base64,'+(await sharp({create:{width:600,height:900,channels:3,background:color}}).webp().toBuffer()).toString('base64');
 const original=await webp('#6a9');await db.run('UPDATE book_details SET cover=? WHERE book_id IN (1,2)',original);
 const guest=f.browser();
 const hero=(await guest.request('/api/hero-books')).data.items;
 assert.deepEqual(hero.map(b=>b.id).sort(),[1,2]);
 const path=hero.find(b=>b.id===1).cover;
 const raw=await guest.request('/api/books/1');assert.equal(raw.data.cover,original);
 const result=await guest.request('/api/books?sort=newest&limit=2&page=3&compact=1');
 assert.equal(result.data.total,6);assert.deepEqual(result.data.items.map(b=>b.id),[2,1]);assert.equal(result.data.items[1].cover,path);
 const state=(await guest.request('/api/state?sort=newest&page=3&limit=2&compact=1')).data;
 assert.equal(state.books.find(b=>b.id===1).cover,path);
 const login=(await guest.request('/api/state?view=login&compact=1&limit=0')).data;
 assert.ok(login.auth.csrf);assert.equal(login.account,null);
 assert.deepEqual(login.books,[]);assert.deepEqual(login.copies,[]);assert.equal(login.catalog,undefined);
 const catalogState=(await guest.request('/api/state?view=catalog&compact=1')).data;
 assert.equal(catalogState.catalog.total,6);assert.ok(catalogState.books.length>0);
 const image=await fetch(f.base+path);
 assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/webp');assert.match(image.headers.get('cache-control'),/immutable/);
 const metadata=await sharp(Buffer.from(await image.arrayBuffer())).metadata();
 assert.deepEqual([metadata.width,metadata.height],[360,540]);
 assert.equal((await fetch(f.base+path,{headers:{'If-None-Match':image.headers.get('etag')}})).status,304);
 const card=await fetch(f.base+path+'&size=card',{headers:{'If-None-Match':image.headers.get('etag')}});
 assert.equal(card.status,200);assert.notEqual(card.headers.get('etag'),image.headers.get('etag'));
 const cardSize=await sharp(Buffer.from(await card.arrayBuffer())).metadata();
 assert.deepEqual([cardSize.width,cardSize.height],[180,270]);
 await db.run('UPDATE book_details SET cover=? WHERE book_id=1',await webp('#22a'));
 assert.notEqual((await guest.request('/api/books/1?compact=1')).data.cover,path);
 assert.equal((await fetch(f.base+path)).status,404);
});

test('staff screens fetch bounded resources and catalogue counts follow committed stock changes',async t=>{
 const f=await fixture(t),s=await f.admin(),guest=f.browser(),db=f.app.db;
 await db.exec(`INSERT INTO books(title,author,isbn,category,color,code)
  SELECT 'Тестове видання '||i,'Тестовий автор','1000000'||lpad(i::text,6,'0'),'Тестова категорія','#ddd','T-'||i
  FROM generate_series(1,55) seed(i)`);
 assert.equal((await guest.request('/api/staff/readers')).status,401);
 const overview=(await s.request('/api/state?view=dashboard&compact=1')).data;
 assert.equal(overview.workspace,'dashboard');assert.equal(overview.totals.books,61);
 assert.equal(overview.books.length,0);assert.equal(overview.readers.length,0);
 const inventory=(await s.request('/api/state?view=inventory&compact=1&page=2&search='+encodeURIComponent('Тестове видання'))).data;
 assert.equal(inventory.catalog.total,55);assert.equal(inventory.catalog.limit,50);
 assert.equal(inventory.books.length,5);assert.equal(inventory.copies.length,0);
 const scopedReport=(await s.request('/api/state?view=reports&from=2020-01-01&to=2030-01-01')).data;
 assert.equal(scopedReport.report.issued,1);assert.equal(scopedReport.loans.length,0);
 const readers=(await s.request('/api/staff/readers?search=LF-0002')).data.items;
 assert.deepEqual(readers.map(r=>r.id),[2]);
 const card=(await s.request('/api/staff/readers/2')).data;
 assert.equal(card.history.items.length,1);assert.equal(card.reader.id,2);
 const parameter=new URLSearchParams({search:'Лісова пісня',available:'1'});
 assert.equal((await guest.request('/api/books?'+parameter)).data.total,1);
 await db.run('INSERT INTO withdrawals VALUES(?,?,?)',3,'Тест ревізії',new Date().toISOString());
 const empty=(await guest.request('/api/books?'+parameter)).data;
 assert.equal(empty.total,0);assert.deepEqual(empty.items,[]);
 assert.equal((await s.request('/api/staff/copies?bookId=3&readerId=2')).data.items.length,0);
 assert.equal((await s.request('/api/staff/copies?bookId=3')).data.items[0].status,'written_off');
});

test('wishlist updates can return only the list while preserving replay and private access',async t=>{
 const f=await fixture(t),user=await f.activate(await f.account(70));
 assert.equal((await user.request('/api/staff/readers')).status,403);
 const body={action:'wishlist',payload:{bookId:3}},header={'Idempotency-Key':randomUUID()};
 const added=await user.request('/api/action?delta=1',body,header);
 assert.equal(added.status,200);assert.deepEqual(added.data.patch.wishlist,[3]);assert.equal(added.data.state,undefined);
 assert.deepEqual((await user.request('/api/action?delta=1',body,header)).data.patch.wishlist,[3]);
 assert.deepEqual((await user.request('/api/state')).data.wishlist,[3]);
});
test('rate limiting and expired verification tokens fail without leaking accounts',async t=>{
 const f=await fixture(t),b=await f.account(7),raw=await f.tokenFor(b);
 await f.app.db.run('UPDATE one_time_tokens SET expires_at=0');assert.equal((await b.auth('verify',{token:raw})).status,400);
 let r;for(let i=0;i<11;i++)r=await b.auth('login',{email:'missing@example.test',password:'bad'});assert.equal(r.status,429);
});
