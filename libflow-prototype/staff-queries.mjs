import {LibraryError,localDate} from './library.mjs';
import {bookCount,catalog,report,searchPattern,stockCounts} from './queries.mjs';

export const staffViews=new Set(['dashboard','inventory','circulation','readers','queue','reports','audit','settings','profile','catalog','help']);
const pageSize=50;
const loanFields=`SELECT l.*,b.id AS book_id,b.title,c.inventory,u.name AS reader_name
 FROM loans l JOIN copies c ON c.id=l.copy_id JOIN books b ON b.id=c.book_id JOIN users u ON u.id=l.user_id`;
const readerFields=`SELECT u.id,u.role,u.name,p.email,p.phone,(a.email_verified IS TRUE AND p.phone IS NOT NULL) AS registration_complete,
 (SELECT count(*) FROM loans l WHERE l.user_id=u.id AND l.returned_at IS NULL) AS active_loans
 FROM users u JOIN profiles p ON p.user_id=u.id LEFT JOIN accounts a ON a.user_id=u.id WHERE u.role='reader'`;
const copyFields=`SELECT c.*,CASE WHEN w.copy_id IS NOT NULL THEN 'written_off' WHEN l.id IS NOT NULL THEN 'loaned'
 WHEN r.id IS NOT NULL THEN 'reserved' ELSE 'available' END AS status, r.user_id AS reserved_for, w.reason
 FROM copies c LEFT JOIN withdrawals w ON w.copy_id=c.id LEFT JOIN loans l ON l.copy_id=c.id AND l.returned_at IS NULL
 LEFT JOIN reservations r ON r.copy_id=c.id AND r.status='ready_for_pickup'`;

export function positiveId(value){
 const id=Number(value);
 if(!Number.isInteger(id)||id<1||id>2147483647)throw new LibraryError('Некоректний ідентифікатор.',400);
 return id;
}

function searchTerm(q){
 const term=(q.get('search')??'').trim().toLowerCase();
 if(term.length>200)throw new LibraryError('Пошуковий запит завеликий.',400);
 return term;
}

async function paginate(db,q,sql,params,limit=pageSize){
 const page=Number(q.get('page')??1);
 if(!Number.isInteger(page)||page<1||page>2147483647)throw new LibraryError('Некоректна сторінка.',400);
 const rows=await db.all(sql+' LIMIT ? OFFSET ?',...params,limit+1,(page-1)*limit);
 return {items:rows.slice(0,limit),page,hasNext:rows.length>limit};
}

export async function staffReaders(db,q){
 const term=searchTerm(q);
 const where=[],params=[];
 if(q.has('id')){where.push('u.id=?');params.push(positiveId(q.get('id')));}
 if(term){
  where.push("lower(u.id::text || ' LF-' || lpad(u.id::text,greatest(4,length(u.id::text)),'0') || ' ' || u.name || ' ' || p.email || ' ' || coalesce(p.phone,'')) LIKE ? ESCAPE '\\'");
  params.push(searchPattern(term));
 }
 if(q.get('eligible')==='1')where.push('a.email_verified IS TRUE AND p.phone IS NOT NULL');
 const clause=where.length?' AND '+where.join(' AND '):'';
 return paginate(db,q,readerFields+clause+' ORDER BY u.name,u.id',params);
}

function overdue(items,today){
 return items.map(loan=>({...loan,overdue:!loan.returned_at&&loan.due_date<today}));
}

function libraryDate(library,settings){
 const now=new Date(settings.demoNow??library.clock());
 return {now:now.toISOString(),today:localDate(now,settings.timeZone)};
}

export async function staffReaderDetail(library,q,id){
 const db=library.db,reader=await db.one(readerFields+' AND u.id=?',id);
 if(!reader)throw new LibraryError('Читача не знайдено.',404);
 const {today}=libraryDate(library,await library.settings());
 const result=await paginate(db,q,loanFields+' WHERE l.user_id=? ORDER BY l.id DESC',[id]);
 return {reader,history:{...result,items:overdue(result.items,today)}};
}

export async function staffCopies(db,q){
 const bookId=positiveId(q.get('bookId')),readerId=q.has('readerId')?positiveId(q.get('readerId')):null,term=searchTerm(q);
 const conditions=['c.book_id=?'],params=[bookId];
 if(readerId){
  conditions.push(`w.copy_id IS NULL AND l.id IS NULL AND
   (r.user_id=? OR (r.id IS NULL AND NOT EXISTS(
     SELECT 1 FROM reservations held WHERE held.user_id=? AND held.book_id=c.book_id AND held.status='ready_for_pickup'
   )))`);
  params.push(readerId,readerId);
 }
 if(term){
  conditions.push("lower(c.inventory || ' ' || c.number::text) LIKE ? ESCAPE '\\'");
  params.push(searchPattern(term));
 }
 return paginate(db,q,copyFields+' WHERE '+conditions.join(' AND ')+' ORDER BY c.id',params);
}

export async function workspaceState(library,actor,view){
 const settings=await library.settings(),time=libraryDate(library,settings);
 const days=['Нд','Пн','Вт','Ср','Чт','Пт','Сб'];
 return {workspace:view,actor,settings,...time,
  books:[],copies:[],loans:[],reservations:[],readers:[],audit:[],notifications:[],wishlist:[],totals:{books:0,copies:0,available:0,loans:0},
  scheduleLabel: settings.weeklyHours
   ? settings.weekdays.map(day=>`${days[day]} ${settings.weeklyHours[day]?.map(v=>v.start+'–'+v.end).join(', ')??''}`).join(' · ')
   : settings.weekdays.length?`${settings.weekdays.map(day=>days[day]).join(', ')} · до ${settings.closeTime}`:'Графік ще не налаштовано',
 };
}

export async function staffState(library,session,q,revision){
 const db=library.db,view=q.get('view'),term=searchTerm(q),tab=q.get('tab');
 const actor={id:session.user_id,name:session.name,role:session.role};
 const state=await workspaceState(library,actor,view);
 const {now,today}=state;
 state.profile={...actor,email:session.email,phone:session.phone};

 if(view==='catalog'||view==='inventory'){
  const query=new URLSearchParams(q);
  if(view==='inventory')query.set('limit',String(pageSize));
  state.catalog=await catalog(db,query,revision);
  state.books=state.catalog.items;
 }
 if(view==='dashboard'||view==='inventory'||view==='catalog'){
  const stock=await stockCounts(db,revision);
  state.totals={...state.totals,books:await bookCount(db,revision),copies:stock.copies-stock.withdrawn,available:stock.copies-stock.unavailable};
 }
 if(view==='dashboard'){
  state.loans=overdue(await db.all(loanFields+' WHERE l.returned_at IS NULL ORDER BY l.id DESC LIMIT 5'),today);
  state.audit=await db.all('SELECT a.*,u.name AS actor_name FROM audit a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 5');
  state.summary=await db.one(`SELECT
   (SELECT count(*) FROM loans WHERE returned_at IS NULL) AS active,
   (SELECT count(*) FROM loans WHERE returned_at IS NULL AND due_date<?) AS overdue,
   (SELECT count(*) FROM reservations WHERE status='ready_for_pickup') AS ready`,today);
 }
 if(view==='circulation'){
  const conditions=[tab==='history'?'l.returned_at IS NOT NULL':'l.returned_at IS NULL'],params=[];
  if(tab==='overdue'){conditions.push('l.due_date<?');params.push(today);}
  if(term){conditions.push("lower(b.title || ' ' || u.name || ' ' || c.inventory) LIKE ? ESCAPE '\\'");params.push(searchPattern(term));}
  const result=await paginate(db,q,loanFields+' WHERE '+conditions.join(' AND ')+' ORDER BY l.id DESC',params);
  state.loans=overdue(result.items,today);state.pagination={page:result.page,hasNext:result.hasNext};
 }
 if(view==='readers'){
  const result=await staffReaders(db,q);
  state.readers=result.items;state.pagination={page:result.page,hasNext:result.hasNext};
 }
 if(view==='queue'){
  const clause=tab==='waiting'||tab==='ready_for_pickup'?' AND r.status=?':'';
  const result=await paginate(db,q,`SELECT r.*,b.title,u.name AS reader_name,
   CASE WHEN r.status='waiting' THEN (SELECT count(*) FROM reservations x WHERE x.book_id=r.book_id
     AND x.status='waiting' AND (x.created_at,x.id)<=(r.created_at,r.id)) END AS position
   FROM reservations r JOIN books b ON b.id=r.book_id JOIN users u ON u.id=r.user_id
   WHERE r.status IN ('waiting','ready_for_pickup')${clause} ORDER BY r.created_at,r.id`,clause?[tab]:[]);
  state.reservations=result.items;state.pagination={page:result.page,hasNext:result.hasNext};
 }
 if(view==='audit'){
  const clause=term?" WHERE lower(a.message || ' ' || coalesce(u.name,'Система')) LIKE ? ESCAPE '\\'":'';
  const result=await paginate(db,q,`SELECT a.*,u.name AS actor_name FROM audit a LEFT JOIN users u ON u.id=a.actor_id${clause} ORDER BY a.id DESC`,term?[searchPattern(term)]:[]);
  state.audit=result.items;state.pagination={page:result.page,hasNext:result.hasNext};
 }
 if(view==='reports')state.report=await report(db,q,new Date(now));
 return state;
}
