import nodemailer from 'nodemailer';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
export class AccountMail {
 constructor(db,{key,origin,mode='file',directory,smtpUrl,from='LibFlow <library@example.test>',sender}={}){
  Object.assign(this,{db,key,origin,mode,directory,from,sender});
  if(mode==='smtp'){
   const url=new URL(smtpUrl);
   if(!['smtp:','smtps:'].includes(url.protocol))throw new Error('SMTP_URL must use smtp:// or smtps://');
   this.transport=nodemailer.createTransport({host:url.hostname,port:Number(url.port||(url.protocol==='smtps:'?465:587)),secure:url.protocol==='smtps:',requireTLS:url.protocol==='smtp:'&&!['127.0.0.1','localhost'].includes(url.hostname),auth:url.username?{user:decodeURIComponent(url.username),pass:decodeURIComponent(url.password)}:undefined,connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000});
  }
 }
 encrypt(text){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,iv);const data=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64');}
 decrypt(text){const b=Buffer.from(text,'base64'),d=createDecipheriv('aes-256-gcm',this.key,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8');}
 async enqueue(userId,email,kind,url){
  const now=Date.now();
  await this.db.run('INSERT INTO account_email(user_id,recipient,kind,payload,created_at,next_attempt) VALUES(?,?,?,?,?,?)',userId,email,kind,this.encrypt(url),now,now);
 }
 async enqueueNotice(userId,event){
  const recipient=await this.db.one('SELECT p.email FROM profiles p JOIN accounts a ON a.user_id=p.user_id WHERE p.user_id=? AND a.email_verified=true',userId);
  if(recipient)await this.enqueue(userId,recipient.email,'circulation',JSON.stringify(event));
 }
 async noticeContent(item){
  const event=JSON.parse(this.decrypt(item.payload));
  const recipient=await this.db.one('SELECT p.email FROM profiles p JOIN accounts a ON a.user_id=p.user_id WHERE p.user_id=? AND a.email_verified=true AND p.email=?',item.user_id,item.recipient);
  if(!recipient)return null;
  if(event.type==='ready'){
   const r=await this.db.one("SELECT r.deadline,r.ready_at,r.copy_id,b.title FROM reservations r JOIN books b ON b.id=r.book_id WHERE r.id=? AND r.user_id=? AND r.status='ready_for_pickup'",event.id,item.user_id);
   if(!r||r.ready_at!==event.readyAt||r.copy_id!==event.copyId||new Date(r.deadline).getTime()<=Date.now())return null;
   const settings=JSON.parse((await this.db.one('SELECT value FROM settings WHERE id=1')).value);
   const deadline=new Intl.DateTimeFormat('uk-UA',{timeZone:settings.timeZone,dateStyle:'medium',timeStyle:'short'}).format(new Date(r.deadline));
   return {subject:'LibFlow — книга готова до отримання',text:`Книга «${r.title}» готова до отримання. Заберіть її до ${deadline} за часом бібліотеки.\n\nПеревірити бронювання: ${this.origin}/#/reservations`};
  }
  if(!['issued','renewed','returned','due_soon','overdue'].includes(event.type))throw new Error('Unknown circulation email type');
  const loan=await this.db.one('SELECT l.due_date,l.returned_at,b.title FROM loans l JOIN copies c ON c.id=l.copy_id JOIN books b ON b.id=c.book_id WHERE l.id=? AND l.user_id=?',event.id,item.user_id);
  if(!loan)return null;
  if(event.type==='returned'?!loan.returned_at:loan.returned_at||loan.due_date!==event.dueDate)return null;
  if(event.type==='due_soon'||event.type==='overdue'){
   const settings=JSON.parse((await this.db.one('SELECT value FROM settings WHERE id=1')).value);
   const parts=new Intl.DateTimeFormat('en-US',{timeZone:settings.timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
   const part=type=>parts.find(p=>p.type===type).value,today=`${part('year')}-${part('month')}-${part('day')}`;
   if(event.type==='due_soon'&&loan.due_date<today||event.type==='overdue'&&loan.due_date>=today)return null;
  }
  const due=loan.due_date.split('-').reverse().join('.');
  const templates={
   issued:['Книгу видано',`Вам видано «${loan.title}». Поверніть книгу до ${due}.`],
   renewed:['Строк продовжено',`Строк читання «${loan.title}» продовжено на 7 днів. Нова дата повернення: ${due}.`],
   returned:['Книгу повернуто',`Повернення «${loan.title}» оформлено. Дякуємо!`],
   due_soon:['Нагадування про повернення',`Нагадуємо: «${loan.title}» потрібно повернути до ${due}.`],
   overdue:['Прострочено повернення',`Строк повернення «${loan.title}» минув ${due}. Будь ласка, поверніть книгу до бібліотеки.`]
  };
  const [subject,text]=templates[event.type];
  return {subject:`LibFlow — ${subject}`,text:`${text}\n\nАктуальний стан: ${this.origin}/#/loans`};
 }
 async deliver(){
  if(this.running)return;this.running=true;
  try{
   for(let i=0;i<10;i++){
    const item=await this.db.transaction(async()=>{
     const next=await this.db.one('SELECT * FROM account_email WHERE sent_at IS NULL AND failed=false AND next_attempt<=? AND (lease_until IS NULL OR lease_until<?) ORDER BY id LIMIT 1',Date.now(),Date.now());
     if(next)await this.db.run('UPDATE account_email SET lease_until=? WHERE id=?',Date.now()+120000,next.id);
     return next;
    });
    if(!item)break;
    try{
     let subject,text;
     if(item.kind==='circulation'){
      const content=await this.noticeContent(item);
      if(!content){await this.db.run('DELETE FROM account_email WHERE id=?',item.id);continue;}
      ({subject,text}=content);
     }else{
      const url=this.decrypt(item.payload);subject=item.kind==='reset'?'LibFlow — відновлення пароля':'LibFlow — підтвердіть email';
      text=`${subject}\n\nВідкрийте одноразове посилання:\n${url}\n\n${item.kind==='reset'?'Посилання діє 1 годину.':'Посилання діє 24 години.'}\nЯкщо ви не подавали запит, проігноруйте лист.`;
     }
     const message={from:this.from,to:item.recipient,subject,text,messageId:`<libflow-${item.id}@${new URL(this.origin).hostname}>`};
     if(this.sender)await this.sender(message);
     else if(this.mode==='smtp')await this.transport.sendMail(message);
     else{
      await mkdir(this.directory,{recursive:true});
      const mail=await nodemailer.createTransport({streamTransport:true,buffer:true,newline:'unix'}).sendMail(message);
      await writeFile(join(this.directory,`${item.id}.eml`),mail.message,{mode:0o600});
     }
     await this.db.run('UPDATE account_email SET sent_at=?,payload=NULL,lease_until=NULL WHERE id=?',Date.now(),item.id);
    }catch{
     const attempts=item.attempts+1;
     await this.db.run('UPDATE account_email SET attempts=?,next_attempt=?,lease_until=NULL,failed=? WHERE id=?',attempts,Date.now()+Math.min(3600000,30000*2**Math.min(attempts,7)),attempts>=10,item.id);
     // Never log SMTP URLs, recipients, bodies, or provider errors containing them.
     console.error(`Account email #${item.id}: delivery failed; attempt ${attempts}.`);
    }
   }
  }finally{this.running=false;}
 }
 async close(){this.transport?.close();}
}
