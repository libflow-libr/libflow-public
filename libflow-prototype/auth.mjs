import {argon2, randomBytes, createHash, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import * as oidc from 'openid-client';
import {LibraryError} from './library.mjs';
import {normalizePhone,phoneError} from './public/phone.js';
const derive=promisify(argon2);
export const token=()=>randomBytes(32).toString('base64url');
export const digest=value=>createHash('sha256').update(String(value)).digest('hex');
export const normalizeEmail=value=>String(value??'').trim().toLowerCase();
export function contact(data,{phoneRequired=true}={}){
 const name=String(data.name??'').trim(),email=normalizeEmail(data.email),phone=normalizePhone(data.phone);
 if(name.length<2||name.length>100||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new LibraryError('Перевірте ім’я та email.',400);
 if(phone===null||(phoneRequired&&!phone))throw new LibraryError(phoneError,400);
 return {name,email,phone:phone||null};
}
let hashing=0;
async function hashBytes(password,salt){
 if(hashing>=4)throw new LibraryError('Сервер зайнятий. Повторіть за кілька секунд.',429);
 hashing++;
 try{return await derive('argon2id',{message:password,nonce:salt,parallelism:1,tagLength:32,memory:65536,passes:3});}finally{hashing--;}
}
export async function passwordHash(password){
 if(typeof password!=='string'||password.length<10||Buffer.byteLength(password)>256)throw new LibraryError('Пароль: від 10 символів, не більше 256 байтів.',400);
 const salt=randomBytes(16),value=await hashBytes(password,salt);
 return `$argon2id$v=19$m=65536,t=3,p=1$${salt.toString('base64')}$${value.toString('base64')}`;
}
async function checkPassword(password,stored){
 if(typeof password!=='string'||Buffer.byteLength(password)>256)return false;
 const parts=stored?.split('$');
 const value=await hashBytes(password,parts?.length===6?Buffer.from(parts[4],'base64'):Buffer.alloc(16));
 return parts?.length===6&&timingSafeEqual(value,Buffer.from(parts[5],'base64'));
}
export class Auth {
 constructor(db,mail,{origin,googleClientId,googleClientSecret,clock=()=>Date.now(),sessionHours=24}={}){
  Object.assign(this,{db,mail,origin,googleClientId,googleClientSecret,clock,sessionHours});
 }
 async audit(id,message){await this.db.run('INSERT INTO audit(actor_id,message,created_at) VALUES(?,?,?)',id,message,new Date(this.clock()).toISOString());await this.db.changed();}
 async limited(key,max=10,window=15*60*1000){
  const now=this.clock(),hashed=digest(key);
  const row=await this.db.one(`INSERT INTO rate_limits(key,hits,reset_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN rate_limits.reset_at<=? THEN 1 ELSE rate_limits.hits+1 END,reset_at=CASE WHEN rate_limits.reset_at<=? THEN excluded.reset_at ELSE rate_limits.reset_at END RETURNING hits`,hashed,now+window,now,now);
  if(row.hits>max)throw new LibraryError('Забагато спроб. Повторіть пізніше.',429);
 }
 async session(raw,{lock=false}={}){
  if(!raw)return null;
  return this.db.one(`SELECT s.*,u.name,u.role,p.email,p.phone,a.email_verified,a.password_hash IS NOT NULL AS has_password,
    EXISTS (SELECT 1 FROM oauth_identities i WHERE i.user_id=s.user_id) AS google_linked
    FROM sessions s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN profiles p ON p.user_id=u.id LEFT JOIN accounts a ON a.user_id=u.id
    WHERE s.token_hash=? AND s.expires_at>?${lock?' FOR UPDATE OF s':''}`,digest(raw),this.clock());
 }
 async newSession(userId=null,previous){
  const raw=token(),csrf=token(),now=this.clock();
  await this.db.transaction(async()=>{
   if(userId&&!await this.db.one('SELECT user_id FROM accounts WHERE user_id=?',userId))throw new LibraryError('Обліковий запис більше не доступний.',401);
   if(previous)await this.db.run('DELETE FROM sessions WHERE token_hash=?',digest(previous));
   await this.db.run('INSERT INTO sessions VALUES(?,?,?,?,?)',digest(raw),userId,csrf,now+(userId?this.sessionHours*3600000:3600000),now);
  });
  return {raw,csrf};
 }
 requireActive(s){
  if(!s?.user_id)throw new LibraryError('Увійдіть до облікового запису.',401);
  if(!s.email_verified||!s.phone)throw new LibraryError('Підтвердіть email і додайте телефон, щоб завершити реєстрацію.',403);
  return s.user_id;
 }
 async sendToken(id,kind,email){
  const raw=token(),now=this.clock();
  await this.db.run('DELETE FROM one_time_tokens WHERE user_id=? AND kind=?',id,kind);
  await this.db.run('UPDATE account_email SET failed=true,payload=NULL WHERE user_id=? AND kind=? AND sent_at IS NULL',id,kind);
  await this.db.run('INSERT INTO one_time_tokens VALUES(?,?,?,?,?,?)',digest(raw),id,kind,email,now+(kind==='reset'?3600000:86400000),now);
  await this.mail.enqueue(id,email,kind,`${this.origin}/#/${kind==='reset'?'reset':'verify'}?token=${raw}`);
 }
 async register(data){
  const p=contact(data),hash=await passwordHash(data.password);
  return this.db.transaction(async()=>{
   if(await this.db.one('SELECT user_id FROM profiles WHERE email=? OR phone=?',p.email,p.phone))throw new LibraryError('Email або телефон уже використовується.',409);
   const id=(await this.db.run("INSERT INTO users(name,role) VALUES(?,'reader')",p.name)).lastInsertRowid;
   await this.db.run('INSERT INTO profiles VALUES(?,?,?)',id,p.email,p.phone);
   await this.db.run('INSERT INTO accounts(user_id,password_hash) VALUES(?,?)',id,hash);
   await this.sendToken(id,'verify',p.email);
   await this.audit(id,'Реєстрація читача');return id;
  });
 }
 async login(email,password){
  const p=await this.db.one('SELECT p.user_id,a.password_hash,a.password_version FROM profiles p JOIN accounts a ON a.user_id=p.user_id WHERE p.email=?',normalizeEmail(email));
  if(!await checkPassword(password,p?.password_hash))throw new LibraryError('Неправильний email або пароль.',401);
  return this.db.transaction(async()=>{
   const current=await this.db.one('SELECT password_version FROM accounts WHERE user_id=?',p.user_id);
   if(current.password_version!==p.password_version)throw new LibraryError('Пароль змінився. Увійдіть знову.',401);
   return p.user_id;
  });
 }
 async verify(raw){
  return this.db.transaction(async()=>{
   const t=await this.db.one("SELECT * FROM one_time_tokens WHERE token_hash=? AND kind IN ('verify','email') AND expires_at>?",digest(raw),this.clock());
   if(!t)throw new LibraryError('Посилання недійсне або вже використане.',400);
   if(await this.db.one('SELECT user_id FROM profiles WHERE email=? AND user_id<>?',t.email,t.user_id))throw new LibraryError('Цей email уже використовується.',409);
   await this.db.run('UPDATE profiles SET email=? WHERE user_id=?',t.email,t.user_id);
   await this.db.run('UPDATE accounts SET email_verified=true WHERE user_id=?',t.user_id);
   await this.db.run("DELETE FROM one_time_tokens WHERE user_id=? AND kind IN ('verify','email','reset')",t.user_id);
   await this.audit(t.user_id,'Підтвердження email');
   return t.user_id;
  });
 }
 async requestEmail(email,kind){
  await this.db.transaction(async()=>{
   const p=await this.db.one('SELECT p.*,a.email_verified FROM profiles p JOIN accounts a ON a.user_id=p.user_id WHERE email=?',normalizeEmail(email));
   if(p&&(kind==='reset'||!p.email_verified))await this.sendToken(p.user_id,kind,p.email);
  });
  return 'Якщо обліковий запис існує, інструкцію надіслано на email.';
 }
 async reset(raw,password){
  const hash=await passwordHash(password);
  await this.db.transaction(async()=>{
   const t=await this.db.one("SELECT * FROM one_time_tokens WHERE token_hash=? AND kind='reset' AND expires_at>?",digest(raw),this.clock());
   if(!t)throw new LibraryError('Посилання недійсне або вже використане.',400);
   const p=await this.db.one('SELECT email FROM profiles WHERE user_id=?',t.user_id);
   if(p.email!==t.email)throw new LibraryError('Email змінився. Запросіть нове посилання.',400);
   await this.db.run('UPDATE accounts SET password_hash=?,password_version=password_version+1 WHERE user_id=?',hash,t.user_id);
   await this.db.run("DELETE FROM one_time_tokens WHERE user_id=? AND kind='reset'",t.user_id);
   await this.db.run('DELETE FROM sessions WHERE user_id=?',t.user_id);
   await this.audit(t.user_id,'Відновлення пароля; усі сеанси завершено');
  });
 }
 async changePassword(id,currentPassword,password){
  const a=await this.db.one('SELECT * FROM accounts WHERE user_id=?',id);
  if(!a?.password_hash)throw new LibraryError('Для облікового запису Google встановіть пароль через «Відновити доступ».',400);
  if(!await checkPassword(currentPassword,a.password_hash))throw new LibraryError('Поточний пароль неправильний.',403);
  const hash=await passwordHash(password);
  await this.db.transaction(async()=>{
   if((await this.db.one('SELECT password_version FROM accounts WHERE user_id=?',id)).password_version!==a.password_version)throw new LibraryError('Пароль уже змінено. Увійдіть знову.',409);
   await this.db.run('UPDATE accounts SET password_hash=?,password_version=password_version+1 WHERE user_id=?',hash,id);
   await this.db.run('DELETE FROM sessions WHERE user_id=?',id);
   await this.db.run("DELETE FROM one_time_tokens WHERE user_id=? AND kind='reset'",id);
   await this.audit(id,'Зміна пароля; усі сеанси завершено');
  });
 }
 async deleteAccount(session,password,library){
  if(!session?.user_id)throw new LibraryError('Увійдіть до облікового запису.',401);
  if(session.role!=='reader')throw new LibraryError('Видалення доступне лише читачеві для власного облікового запису.',403);
  const id=session.user_id,a=await this.db.one('SELECT password_hash,password_version FROM accounts WHERE user_id=?',id);
  if(!a?.password_hash)throw new LibraryError('Для облікового запису Google спочатку встановіть пароль через відновлення доступу.',400);
  if(!await checkPassword(password,a.password_hash))throw new LibraryError('Поточний пароль неправильний.',403);
  await this.db.transaction(async()=>{
   const current=await this.db.one('SELECT a.password_version,u.role FROM accounts a JOIN users u ON u.id=a.user_id JOIN sessions s ON s.user_id=u.id WHERE u.id=? AND s.token_hash=? AND s.expires_at>?',id,session.token_hash,this.clock());
   if(!current||current.role!=='reader'||current.password_version!==a.password_version)throw new LibraryError('Сеанс або пароль змінився. Увійдіть знову.',401);
   if(await this.db.one('SELECT id FROM loans WHERE user_id=? AND returned_at IS NULL',id))throw new LibraryError('Спочатку поверніть усі книги до бібліотеки.',409);
   await this.db.run("UPDATE reservations SET status='cancelled',reason='Скасовано у зв’язку з видаленням акаунта' WHERE user_id=? AND status IN ('waiting','ready_for_pickup')",id);
   await this.db.run('DELETE FROM notification_reads WHERE notification_id IN (SELECT id FROM notifications WHERE user_id=?)',id);
   for(const table of ['notifications','wishlist','idempotency','one_time_tokens','oauth_identities','account_email','sessions','accounts','profiles'])await this.db.run(`DELETE FROM ${table} WHERE ${table==='idempotency'?'actor_id':'user_id'}=?`,id);
   await this.db.run('UPDATE users SET name=? WHERE id=?',`Видалений читач #${id}`,id);
   await this.audit(id,'Видалення облікового запису читача');
   await this.db.run('UPDATE audit SET actor_id=NULL WHERE actor_id=?',id);
   await library.reconcile();
  });
 }
 async profile(session,data){
  if(!session?.user_id)throw new LibraryError('Увійдіть.',401);
  const p=contact(data),id=Number(data.userId??session.user_id);
  if(id!==session.user_id&&session.role!=='librarian')throw new LibraryError('Доступ заборонено.',403);
  return this.db.transaction(async()=>{
   const old=await this.db.one('SELECT * FROM profiles WHERE user_id=?',id);
   if(!old)throw new LibraryError('Читача не знайдено.',404);
   if(await this.db.one('SELECT user_id FROM profiles WHERE (email=? OR phone=?) AND user_id<>?',p.email,p.phone,id))throw new LibraryError('Email або телефон уже використовується.',409);
   await this.db.run('UPDATE users SET name=? WHERE id=?',p.name,id);
   await this.db.run('UPDATE profiles SET phone=? WHERE user_id=?',p.phone,id);
   if(old.email!==p.email){
    // The current verified address keeps working until the new address is verified.
    if(!await this.db.one('SELECT user_id FROM accounts WHERE user_id=?',id))await this.db.run('INSERT INTO accounts(user_id) VALUES(?)',id);
    await this.sendToken(id,'email',p.email);
   }
   await this.audit(session.user_id,`Оновлення контактів читача #${id}`);
   return old.email!==p.email?'Телефон та ім’я збережено. Новий email почне діяти після підтвердження.':'Контакти збережено.';
  });
 }
 async bootstrap(data){
  const p=contact(data),hash=await passwordHash(data.password);
  return this.db.transaction(async()=>{
   if(await this.db.one("SELECT u.id FROM users u JOIN accounts a ON a.user_id=u.id WHERE u.role='librarian'"))throw new LibraryError('Бібліотекаря вже створено.',409);
   const legacy=await this.db.one("SELECT id FROM users WHERE role='librarian' ORDER BY id LIMIT 1");
   const id=legacy?.id??(await this.db.run("INSERT INTO users(name,role) VALUES(?,'librarian')",p.name)).lastInsertRowid;
   await this.db.run('UPDATE users SET name=? WHERE id=?',p.name,id);
   await this.db.run('INSERT INTO profiles VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET email=excluded.email,phone=excluded.phone',id,p.email,p.phone);
   await this.db.run('INSERT INTO accounts(user_id,password_hash,email_verified) VALUES(?,?,true)',id,hash);
   await this.audit(id,'Службове створення бібліотекаря');return id;
  });
 }
 async googleConfig(){
  if(!this.googleClientId||!this.googleClientSecret)throw new LibraryError('Google-вхід ще не налаштований. Скористайтеся email і паролем.',503);
  this.oidcConfig??=await oidc.discovery(new URL('https://accounts.google.com'),this.googleClientId,this.googleClientSecret);
  return this.oidcConfig;
 }
 async googleLinkStart(session,currentPassword){
  const id=this.requireActive(session);
  if(session.role!=='reader')throw new LibraryError('Прив’язка Google доступна для профілю читача.',403);
  if(session.google_linked)throw new LibraryError('Google-акаунт уже прив’язано до цього профілю.',409);
  await this.limited(`google-link:${id}`,5);
  const account=await this.db.one('SELECT password_hash FROM accounts WHERE user_id=?',id);
  if(!await checkPassword(currentPassword,account?.password_hash))throw new LibraryError('Поточний пароль неправильний.',403);
  return this.googleStart(session.token_hash);
 }
 async googleStart(linkSessionHash=null){
  const config=await this.googleConfig(),state=token(),nonce=token(),verifier=oidc.randomPKCECodeVerifier();
  const url=oidc.buildAuthorizationUrl(config,{redirect_uri:this.origin+'/api/auth/google/callback',scope:'openid email profile',response_type:'code',code_challenge:await oidc.calculatePKCECodeChallenge(verifier),code_challenge_method:'S256',state,nonce});
  if(linkSessionHash)url.searchParams.set('prompt','select_account');
  const values=[digest(state),verifier,nonce,this.clock()+600000];
  if(linkSessionHash){
   const flow=await this.db.one(`INSERT INTO oauth_flows(state_hash,verifier,nonce,expires_at,link_session_hash)
     SELECT ?,?,?,?,token_hash FROM sessions WHERE token_hash=? AND expires_at>? RETURNING state_hash`,...values,linkSessionHash,this.clock());
   if(!flow)throw new LibraryError('Сеанс завершився. Увійдіть до профілю знову.',401);
  }else await this.db.run('INSERT INTO oauth_flows(state_hash,verifier,nonce,expires_at) VALUES(?,?,?,?)',...values);
  return {state,url:String(url)};
 }
 async googleCallback(url,cookie,raw){
  const state=url.searchParams.get('state');
  if(!state||state!==cookie)throw new LibraryError('Сеанс Google-входу недійсний. Почніть знову.',400);
  const flow=await this.db.transaction(async()=>{
   const f=await this.db.one('DELETE FROM oauth_flows WHERE state_hash=? AND expires_at>? RETURNING *',digest(state),this.clock());
   if(!f)throw new LibraryError('Сеанс Google-входу завершився.',400);return f;
  });
  if(!flow.link_session_hash)return {userId:await this.googleIdentity(await this.googleClaims(url,flow,state))};
  if(!raw||digest(raw)!==flow.link_session_hash)return {linkStatus:'expired'};
  if(url.searchParams.get('error')==='access_denied')return {linkStatus:'cancelled'};
  let claims;
  try{claims=await this.googleClaims(url,flow,state);}
  catch{return {linkStatus:'failed'};}
  return {linkStatus:await this.linkGoogleIdentity(raw,claims)};
 }
 async googleClaims(url,flow,state){
  const config=await this.googleConfig();
  const tokens=await oidc.authorizationCodeGrant(config,url,{pkceCodeVerifier:flow.verifier,expectedState:state,expectedNonce:flow.nonce,idTokenExpected:true});
  return tokens.claims();
 }
 async linkGoogleIdentity(raw,claims){
  if(!claims?.sub||claims.email_verified!==true)return 'email-unverified';
  return this.db.transaction(async()=>{
   const session=await this.session(raw,{lock:true});
   if(session?.role!=='reader'||!session.email_verified||!session.phone||!session.has_password)return 'expired';
   if(normalizeEmail(claims.email)!==session.email)return 'email-mismatch';
   const linked=await this.db.one('INSERT INTO oauth_identities(subject,user_id) VALUES(?,?) ON CONFLICT DO NOTHING RETURNING user_id',claims.sub,session.user_id);
   if(!linked){
    const existing=await this.db.one('SELECT user_id FROM oauth_identities WHERE subject=?',claims.sub);
    return existing?.user_id===session.user_id?'linked':'conflict';
   }
   await this.audit(session.user_id,'Прив’язано Google-акаунт');
   return 'linked';
  });
 }
 async googleIdentity(claims){
  if(!claims?.sub||claims.email_verified!==true)throw new LibraryError('Google не підтвердив email.',403);
  return this.db.transaction(async()=>{
   const known=await this.db.one('SELECT user_id FROM oauth_identities WHERE subject=?',claims.sub);
   if(known)return known.user_id;
   const p=contact({name:claims.name??claims.email,email:claims.email},{phoneRequired:false});
   if(await this.db.one('SELECT user_id FROM profiles WHERE email=?',p.email))throw new LibraryError('Цей email уже зареєстровано. Увійдіть паролем або відновіть доступ і прив’яжіть Google у профілі читача.',409);
   const id=(await this.db.run("INSERT INTO users(name,role) VALUES(?,'reader')",p.name)).lastInsertRowid;
   await this.db.run('INSERT INTO profiles VALUES(?,?,NULL)',id,p.email);
   await this.db.run('INSERT INTO accounts(user_id,email_verified) VALUES(?,true)',id);
   await this.db.run('INSERT INTO oauth_identities VALUES(?,?)',claims.sub,id);
   await this.audit(id,'Реєстрація через Google; очікується телефон');return id;
  });
 }
}
