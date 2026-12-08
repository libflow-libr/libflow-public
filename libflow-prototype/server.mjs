import {createServer} from 'node:http';
import {isIP} from 'node:net';
import {readFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Database} from './database.mjs';
import {FrontendLibrary} from './frontend-library.mjs';
import {LibraryError} from './library.mjs';
import {Auth,digest} from './auth.mjs';
import {AccountMail} from './mail.mjs';
import {configuration} from './config.mjs';
import {importSqlite} from './import-sqlite.mjs';
import {bookCount,catalog,catalogRevision,coverImage,heroBooks,report,stockCounts} from './queries.mjs';
import {positiveId,staffCopies,staffReaderDetail,staffReaders,staffState,staffViews,workspaceState} from './staff-queries.mjs';
import {thumbnail} from './covers.mjs';
import {scheduledBackup} from './backup.mjs';
const root=dirname(fileURLToPath(import.meta.url));
const assets={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/views.js':['views.js','text/javascript'],'/ui.js':['ui.js','text/javascript'],'/api.js':['api.js','text/javascript'],'/phone.js':['phone.js','text/javascript'],'/style.css':['style.css','text/css']};
const authViews=new Set(['login','register','registration-pending','forgot','verify','reset','password','complete']);
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
function cookies(req){return Object.fromEntries((req.headers.cookie??'').split(';').map(v=>v.trim().split(/=(.*)/s).slice(0,2)));}
async function body(req){
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']??''))throw new LibraryError('Очікується JSON.',415);
 if(Number(req.headers['content-length'])>7200000)throw new LibraryError('Запит завеликий.',413);
 const chunks=[];let size=0;
 for await(const chunk of req){size+=chunk.length;if(size>7200000)throw new LibraryError('Запит завеликий.',413);chunks.push(chunk);}
 try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();return value;}catch{throw new LibraryError('Некоректний JSON.',400);}
}
export async function createApplication(options={}){
 const config=await configuration(options),db=await Database.open({databaseUrl:config.databaseUrl,dataDir:config.databasePath});
 const library=new FrontendLibrary(db,config.clock);
 try{if(config.databasePath!==':memory:')await importSqlite(db,config.legacyPath);await library.initialize({seed:config.seed===true});}catch(e){await db.close();throw e;}
 const mail=new AccountMail(db,{key:config.key,origin:config.origin,mode:config.mailMode,directory:join(config.dataDir,'mail'),smtpUrl:config.smtpUrl,from:config.mailFrom,sender:config.mailSender});
 library.mail=mail;
 const auth=new Auth(db,mail,{...config,clock:config.authClock}),secure=new URL(config.origin).protocol==='https:',cookieName=secure?'__Host-libflow':'libflow';
 const cookie=(name,value,age)=>`${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure?'; Secure':''}`;
 const streams=new Set();let closing=false,workerRunning=false,workerPromise,mailPromise,backupPromise,backupRunning=false,lastCleanup=0,lastRevision=await db.revision(),lastWorkerSuccess=Date.now();
 const dropStream=s=>{streams.delete(s);if(!s.res.writableEnded&&!s.res.destroyed)s.res.end();};
 const readOnly={lock:false,readOnly:true};
 const readCatalog=q=>db.transaction(async()=>catalog(db,q,await catalogRevision(db)),readOnly);
 const snapshot=async (raw,q=new URLSearchParams(),requireSession=false)=>db.transaction(async()=>{
  const session=await auth.session(raw),active=session?.user_id&&session.email_verified&&session.phone;
  if(!session&&requireSession)return null;
  const view=q.get('view'),compact=q.get('compact')==='1';
  const authView=compact&&authViews.has(view);
  const revision=authView?null:await catalogRevision(db);
  let state;
  if(authView){
   const actor=active?{id:session.user_id,name:session.name,role:session.role}:{id:0,name:'Гість',role:'guest'};
   state=await workspaceState(library,actor,view);
   if(actor.role==='reader')state.unreadNotifications=(await db.one(`SELECT count(*) AS n FROM notifications n
     WHERE n.user_id=? AND NOT EXISTS(SELECT 1 FROM notification_reads r WHERE r.notification_id=n.id)`,actor.id)).n;
  }else if(active&&session.role==='librarian'&&q.has('view')){
   const selected=new URLSearchParams(q);
   if(!staffViews.has(selected.get('view')))selected.set('view','profile');
   state=await staffState(library,session,selected,revision);
  }else{
   const page=await catalog(db,q,revision);let ids=null;
   if(!active||session.role!=='librarian'){
    const related=active?await db.all(`SELECT book_id FROM wishlist WHERE user_id=? UNION SELECT c.book_id FROM loans l JOIN copies c ON c.id=l.copy_id WHERE l.user_id=? UNION SELECT book_id FROM reservations WHERE user_id=? AND status IN ('waiting','ready_for_pickup')`,session.user_id,session.user_id,session.user_id):[];
    ids=[...new Set([...page.items.map(b=>b.id),...related.map(b=>b.book_id)])];
   }
   state=await library.state(active?session.user_id:0,ids,{compact,items:page.items});
   state.catalog=page;
   state.totals.books=await bookCount(db,revision);
   if(ids!==null){
    const stock=await stockCounts(db,revision);
    state.totals.available=stock.copies-stock.unavailable;
   }
  }
  state.categories=authView?[]:(await db.all('SELECT name FROM categories ORDER BY name')).map(b=>b.name);
  state.account=session?.user_id?{id:session.user_id,name:session.name,email:session.email,phone:session.phone,verified:session.email_verified,complete:!!active,hasPassword:session.has_password,googleLinked:session.google_linked}:null;
  state.auth={csrf:session?.csrf,googleEnabled:!!(config.googleClientId&&config.googleClientSecret),localMail:config.mailMode==='file'};delete state.demoUsers;return state;
 },readOnly);
 const publish=async()=>{
  const revision=await db.revision();if(revision===lastRevision)return;lastRevision=revision;
  for(const s of streams){
   if(s.res.writableEnded||s.res.destroyed||(s.raw&&!await auth.session(s.raw))||s.res.writableLength>65536){dropStream(s);continue;}
   s.res.write(`id: ${revision}\nevent: change\ndata: {}\n\n`);
  }
 };
 const endRevokedStreams=async()=>{for(const s of streams)if(s.res.writableEnded||s.res.destroyed||(s.raw&&!await auth.session(s.raw)))dropStream(s);};
 const server=createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if(secure)res.setHeader('Strict-Transport-Security','max-age=31536000');
  try{
   if(closing)throw new LibraryError('Сервер завершує роботу.',503);
   const actualPort=server.address().port,allowedHosts=new Set([new URL(config.origin).host]);
   if(!config.production){allowedHosts.add(`127.0.0.1:${actualPort}`);allowedHosts.add(`localhost:${actualPort}`);}
   if(!allowedHosts.has(req.headers.host))throw new LibraryError('Некоректна адреса застосунку.',403);
   const url=new URL(req.url,config.origin),path=url.pathname,raw=cookies(req)[cookieName];
   const forwarded=String(req.headers['x-forwarded-for']??'').split(',').at(-1).trim();
   const clientIp=config.trustProxy&&isIP(forwarded)?forwarded:req.socket.remoteAddress;
   if(req.method==='GET'&&assets[path]){const [name,type]=assets[path];res.writeHead(200,{'Content-Type':`${type}; charset=utf-8`,'Cache-Control':'no-cache'});return res.end(await readFile(join(root,'public',name)));}
   if(req.method==='GET'&&path==='/favicon.ico'){res.writeHead(204);return res.end();}
   if(req.method==='GET'&&path==='/api/openapi.json')return json(res,200,JSON.parse(await readFile(join(root,'openapi.json'),'utf8')));
   if(req.method==='GET'&&path==='/api/health'){
    await db.one('SELECT 1 AS ok');return json(res,Date.now()-lastWorkerSuccess<90000?200:503,{status:Date.now()-lastWorkerSuccess<90000?'ok':'degraded',version:'1.0.0',database:db.embedded?'pglite':'postgresql'});
   }
   if(req.method==='GET'&&path==='/api/books')return json(res,200,await readCatalog(url.searchParams));
   if(req.method==='GET'&&path==='/api/hero-books')return json(res,200,{items:await heroBooks(db)});
   const coverPath=/^\/api\/books\/(\d+)\/cover$/.exec(path);
   if(req.method==='GET'&&coverPath){
    const id=Number(coverPath[1]);
    const cover=id>0&&id<=2147483647?await coverImage(db,id):null;
    if(!cover||url.searchParams.get('v')!==cover.version)throw new LibraryError('Обкладинку не знайдено.',404);
    const card=url.searchParams.get('size')==='card';
    const headers={'Cache-Control':'public, max-age=31536000, immutable',ETag:`"webp-${card?'card-1':'1'}-${cover.version}"`};
    if(req.headers['if-none-match']===headers.ETag){res.writeHead(304,headers);return res.end();}
    let image;
    try{image=await thumbnail(cover.bytes,{card});}catch{throw new LibraryError('Обкладинку не знайдено.',404);}
    res.writeHead(200,{...headers,'Content-Type':'image/webp','Content-Length':image.length});return res.end(image);
   }
   if(req.method==='GET'&&/^\/api\/books\/\d+$/.test(path)){
    const result=await readCatalog(new URLSearchParams({id:path.split('/').at(-1),compact:url.searchParams.get('compact')??''}));
    if(!result.items.length)throw new LibraryError('Книгу не знайдено.',404);return json(res,200,result.items[0]);
   }
   if(req.method==='GET'&&path==='/api/state'){
    const state=raw?await snapshot(raw,url.searchParams,true):null;
    if(state)return json(res,200,state);
    await auth.limited('anonymous:'+clientIp,60,60000);
    const anonymous=await auth.newSession();
    res.setHeader('Set-Cookie',cookie(cookieName,anonymous.raw,3600));
    return json(res,200,await snapshot(anonymous.raw,url.searchParams));
   }
   const session=await auth.session(raw);
   if(req.method==='GET'&&path.startsWith('/api/staff/')){
    auth.requireActive(session);if(session.role!=='librarian')throw new LibraryError('Доступно бібліотекарю.',403);
    const reader=/^\/api\/staff\/readers\/(\d+)$/.exec(path);
    const result=await db.transaction(async()=>{
     if(path==='/api/staff/readers')return staffReaders(db,url.searchParams);
     if(path==='/api/staff/copies')return staffCopies(db,url.searchParams);
     if(reader)return staffReaderDetail(library,url.searchParams,positiveId(reader[1]));
     throw new LibraryError('Сторінку не знайдено.',404);
    },readOnly);
    return json(res,200,result);
   }
   if(req.method==='GET'&&['/api/reports','/api/admin/health'].includes(path)){
    auth.requireActive(session);if(session.role!=='librarian')throw new LibraryError('Доступно бібліотекарю.',403);
    if(path==='/api/reports')return json(res,200,await report(db,url.searchParams));
    return json(res,200,{lastWorkerSuccess:new Date(lastWorkerSuccess).toISOString(),mail:await db.one('SELECT count(*) FILTER(WHERE sent_at IS NULL AND failed=false) AS pending,count(*) FILTER(WHERE failed=true AND payload IS NOT NULL) AS failed FROM account_email'),lastBackup:(await db.one("SELECT value FROM metadata WHERE key='last_backup'"))?.value??null});
   }
   if(req.method==='GET'&&path==='/api/events'){
    if(!session)throw new LibraryError('Оновіть сторінку для відновлення сеансу.',401);
    if([...streams].filter(s=>s.hash===session.token_hash).length>=5)throw new LibraryError('Забагато підключень.',429);
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','X-Accel-Buffering':'no',Connection:'keep-alive'});res.write('retry: 1500\n\n');
    const entry={res,raw,hash:session.token_hash};streams.add(entry);res.on('close',()=>streams.delete(entry));res.on('error',()=>streams.delete(entry));return;
   }
   if(req.method==='GET'&&path==='/api/auth/google'){
    await auth.limited('google:'+clientIp,20);const g=await auth.googleStart();
    res.writeHead(302,{Location:g.url,'Set-Cookie':cookie('libflow_oidc',g.state,600),'Cache-Control':'no-store'});return res.end();
   }
   if(req.method==='GET'&&path==='/api/auth/google/callback'){
    let result;
    try{result=await auth.googleCallback(url,cookies(req).libflow_oidc,raw);}
    catch(error){
     if(!(error instanceof LibraryError)||error.status!==409)throw error;
     res.writeHead(303,{Location:'/#/login?googleLink=email-in-use','Set-Cookie':cookie('libflow_oidc','',0),'Cache-Control':'no-store'});return res.end();
    }
    if(result.linkStatus){
     const destination=result.linkStatus==='expired'?'login':'profile';
     const query=result.linkStatus==='linked'?'':'?'+new URLSearchParams({googleLink:result.linkStatus});
     res.writeHead(303,{Location:'/#/'+destination+query,'Set-Cookie':cookie('libflow_oidc','',0),'Cache-Control':'no-store'});return res.end();
    }
    const s=await auth.newSession(result.userId,raw);
    const account=await auth.session(s.raw);
    const destination=account?.email_verified&&account.phone?'catalog':'complete';
    res.writeHead(303,{Location:'/#/'+destination,'Set-Cookie':[cookie(cookieName,s.raw,86400),cookie('libflow_oidc','',0)],'Cache-Control':'no-store'});return res.end();
   }
   if(req.method==='POST'){
    const expected=new Set([config.origin]);if(!config.production)expected.add(`http://${req.headers.host}`);
    if(!expected.has(req.headers.origin)||req.headers['sec-fetch-site']==='cross-site')throw new LibraryError('Сторонній запит відхилено.',403);
    if(!session||req.headers['x-csrf-token']!==session.csrf)throw new LibraryError('Сеанс форми завершився. Оновіть сторінку.',403);
    const data=await body(req);await auth.limited('write:'+clientIp,300,60000);
    if(path.startsWith('/api/auth/')){
     const action=path.slice('/api/auth/'.length);let message='Зміни збережено.',newId,logout=false;
     await auth.limited(`auth:${clientIp}:${action}`,action==='login'?30:12);
     if(action==='google/link'){
      const g=await auth.googleLinkStart(session,data.currentPassword);
      res.setHeader('Set-Cookie',cookie('libflow_oidc',g.state,600));return json(res,200,{url:g.url});
     }
     if(action==='delete-account'&&session?.user_id)await auth.limited(`delete-account:${session.user_id}`,5);
     if(['login','forgot','resend'].includes(action))await auth.limited(`${action}:email:${digest(String(data.email??'').toLowerCase())}`,action==='login'?10:5);
     if(action==='register'){newId=await auth.register(data);message='Обліковий запис створено. Підтвердіть email за посиланням у листі.';}
     else if(action==='login'){
      const s=await db.transaction(async()=>auth.newSession(await auth.login(data.email,data.password),raw));
      await endRevokedStreams();
      res.setHeader('Set-Cookie',cookie(cookieName,s.raw,86400));return json(res,200,{message:'Вхід виконано.',state:await snapshot(s.raw,url.searchParams)});
     }
     else if(action==='logout'){await db.run('DELETE FROM sessions WHERE token_hash=?',session.token_hash);logout=true;message='Ви вийшли з облікового запису.';}
     else if(action==='verify'){await auth.verify(data.token);message='Email підтверджено. Можна увійти до бібліотеки.';}
     else if(action==='forgot'||action==='resend')message=await auth.requestEmail(data.email,action==='forgot'?'reset':'verify');
     else if(action==='reset'){await auth.reset(data.token,data.password);logout=true;message='Пароль змінено. Увійдіть з новим паролем.';}
     else if(action==='password'){auth.requireActive(session);await auth.changePassword(session.user_id,data.currentPassword,data.password);logout=true;message='Пароль змінено, сеанси завершено. Увійдіть знову.';}
     else if(action==='delete-account'){await auth.deleteAccount(session,data.currentPassword,library);logout=true;message='Обліковий запис видалено.';}
     else if(action==='profile')message=await auth.profile(session,data);
     else throw new LibraryError('Невідома дія.',404);
     let activeRaw=raw;
     if(newId!==undefined||logout){const s=await auth.newSession(newId??null,raw);activeRaw=s.raw;res.setHeader('Set-Cookie',cookie(cookieName,s.raw,newId?86400:3600));}
     await endRevokedStreams();await publish();return json(res,200,{message,state:await snapshot(activeRaw,url.searchParams)});
    }
    if(path==='/api/action'){
     const actor=auth.requireActive(session),{action,payload={}}=data;
     if(typeof action!=='string'||!payload||typeof payload!=='object'||Array.isArray(payload))throw new LibraryError('Некоректні параметри.',400);
     for(const key of ['all','approved'])if(payload[key]!==undefined&&typeof payload[key]!=='boolean')throw new LibraryError('Некоректний логічний параметр.',400);
     for(const key of ['bookId','copyId','loanId','readerId','reservationId','userId','id'])if(payload[key]!==undefined&&payload[key]!==''&&(!Number.isSafeInteger(Number(payload[key]))||Number(payload[key])<1||Number(payload[key])>2147483647))throw new LibraryError('Некоректний ідентифікатор.',400);
     const required={reserve:['bookId'],issue:['readerId','bookId'],return:['loanId'],renew:['loanId'],cancel:['reservationId'],withdraw:['copyId'],wishlist:['bookId'],read:payload.all===true?[]:['id']}[action]??[];
     if(required.some(key=>payload[key]===undefined||payload[key]===''))throw new LibraryError('Не всі обов’язкові поля заповнено.',400);
     if(['reset','advance'].includes(action))throw new LibraryError('Тестові операції недоступні на цьому сервері.',403);
     const key=req.headers['idempotency-key'];
     if(typeof key!=='string'||!/^[a-zA-Z0-9_-]{16,100}$/.test(key))throw new LibraryError('Потрібен коректний Idempotency-Key.',400);
     const hash=digest(JSON.stringify(data));
     const message=await db.transaction(async()=>{
      const current=await auth.session(raw);auth.requireActive(current);
      const stored=await db.one('SELECT * FROM idempotency WHERE actor_id=? AND key=?',actor,key);
      if(stored){if(stored.body_hash!==hash)throw new LibraryError('Ключ запиту вже використано для іншої дії.',409);return stored.message;}
      if(action==='issue'){
       if(current.role!=='librarian')throw new LibraryError('Доступно бібліотекарю.',403);
       const reader=await db.one('SELECT a.email_verified,p.phone FROM accounts a JOIN profiles p ON p.user_id=a.user_id WHERE a.user_id=?',Number(payload.readerId));
       if(!reader?.email_verified||!reader.phone)throw new LibraryError('Читач має завершити реєстрацію: підтвердити email і вказати телефон.',409);
      }
      const result=action==='profile'?await auth.profile(current,payload):await library.act(actor,action,payload);
      await db.run('INSERT INTO idempotency VALUES(?,?,?,?,?)',actor,key,hash,result,Date.now());return result;
     });
     await publish();
     if(action==='wishlist'&&url.searchParams.get('delta')==='1'){
      const wishlist=(await db.all('SELECT book_id FROM wishlist WHERE user_id=? ORDER BY book_id',actor)).map(row=>row.book_id);
      return json(res,200,{message,patch:{wishlist}});
     }
     return json(res,200,{message,state:await snapshot(raw,url.searchParams)});
    }
   }
   throw new LibraryError('Сторінку не знайдено.',404);
  }catch(error){
   const conflict=['23505','23514','23503'].includes(error.code),status=error instanceof LibraryError?error.status:conflict?409:500;
   if(status===500)console.error('API failure:',error.code??error.name);
   if(!res.headersSent)json(res,status,{error:error instanceof LibraryError?error.message:conflict?'Дані змінилися або вже використовуються. Оновіть сторінку.':'Не вдалося виконати дію. Спробуйте ще раз.',code:status===409?'CONFLICT':status===403?'FORBIDDEN':status===401?'UNAUTHENTICATED':status===429?'RATE_LIMITED':'REQUEST_FAILED'});else res.end();
  }
 });
 server.requestTimeout=15000;server.headersTimeout=10000;server.keepAliveTimeout=5000;
 const worker=async()=>{
  if(workerRunning||closing)return;workerRunning=true;
  try{
   await library.refresh();await publish();await endRevokedStreams();for(const s of streams)if(!s.res.writableEnded&&!s.res.destroyed)s.res.write(': heartbeat\n\n');
   if(Date.now()-lastCleanup>=60000)await db.transaction(async()=>{
    await db.run('DELETE FROM sessions WHERE expires_at<=?',Date.now());await db.run('DELETE FROM one_time_tokens WHERE expires_at<=?',Date.now());
    await db.run('DELETE FROM oauth_flows WHERE expires_at<=?',Date.now());await db.run('DELETE FROM rate_limits WHERE reset_at<=?',Date.now());
    lastCleanup=Date.now();
   });
   lastWorkerSuccess=Date.now();
  }catch(e){console.error('Worker failure:',e.code??e.name);}finally{workerRunning=false;}
 };
 const ticker=setInterval(()=>{if(!workerRunning)workerPromise=worker();},1000);ticker.unref();
 const mailTicker=setInterval(()=>{if(!closing&&!mail.running)mailPromise=mail.deliver().catch(e=>console.error('Mail worker failure:',e.code??e.name));},3000);mailTicker.unref();
 const backupTicker=setInterval(()=>{if(!closing&&!backupRunning&&config.backups!==false&&config.databasePath!==':memory:'){backupRunning=true;backupPromise=scheduledBackup(db,config).catch(e=>console.error('Backup failure:',e.code??e.name)).finally(()=>{backupRunning=false;});}},60000);backupTicker.unref();
 return {server,db,library,auth,mail,config,worker,snapshot,close:async()=>{
  if(closing)return;closing=true;clearInterval(ticker);clearInterval(mailTicker);clearInterval(backupTicker);for(const s of streams)dropStream(s);
  server.closeIdleConnections();await new Promise(r=>server.close(r));await Promise.allSettled([workerPromise,mailPromise,backupPromise]);await mail.close();await db.close();
 }};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{
  const app=await createApplication();
  app.server.listen(app.config.port,app.config.host,()=>console.log(`LibFlow: ${app.config.origin}\nCtrl+C — зупинити. ${app.config.mailMode==='file'?'Локальні листи: data/mail':''}`));
  app.server.on('error',async e=>{console.error(e.code==='EADDRINUSE'?'Порт зайнятий. Зупиніть попередній сервер.':e.code);await app.close();process.exitCode=1;});
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>app.close());
 }catch(e){console.error('Не вдалося запустити LibFlow:',e.message);process.exitCode=1;}
}
