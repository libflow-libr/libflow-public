import {LibraryError} from './library.mjs';
import {localDate} from './library.mjs';
export async function report(db,q=new URLSearchParams(),now=new Date()){
 const settings=JSON.parse((await db.one('SELECT value FROM settings WHERE id=1')).value),zone=settings.timeZone,today=localDate(now,zone);
 const from=q.get('from')??today.slice(0,7)+'-01',to=q.get('to')??today;
 for(const d of [from,to])if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||Number.isNaN(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d)throw new LibraryError('Некоректний період.',400);
 if(from>to)throw new LibraryError('Початок періоду пізніше завершення.',400);
 const bounds=field=>`to_char(${field}::timestamptz AT TIME ZONE ?,'YYYY-MM-DD') BETWEEN ? AND ?`;
 return db.transaction(async()=>({
  from,to,
  issued:(await db.one(`SELECT count(*) AS n FROM loans WHERE ${bounds('issued_at')}`,zone,from,to)).n,
  returned:(await db.one(`SELECT count(*) AS n FROM loans WHERE returned_at IS NOT NULL AND ${bounds('returned_at')}`,zone,from,to)).n,
  active:(await db.one('SELECT count(*) AS n FROM loans WHERE returned_at IS NULL')).n,
  overdue:(await db.one('SELECT count(*) AS n FROM loans WHERE returned_at IS NULL AND due_date<?',today)).n,
  reservations:(await db.one("SELECT count(*) AS n FROM reservations WHERE status IN ('waiting','ready_for_pickup')")).n,
  ranking:await db.all(`SELECT b.id,b.code,b.title,b.author,count(*) AS count FROM loans l JOIN copies c ON c.id=l.copy_id JOIN books b ON b.id=c.book_id WHERE ${bounds('l.issued_at')} GROUP BY b.id ORDER BY count DESC,b.id LIMIT 100`,zone,from,to),
 }),{lock:false,readOnly:true});
}
const coverPrefix='data:image/webp;base64,';
const hasCover="d.cover LIKE 'data:image/webp;base64,%'";
export const availableCopy=`NOT EXISTS(SELECT 1 FROM withdrawals w WHERE w.copy_id=c.id)
 AND NOT EXISTS(SELECT 1 FROM loans l WHERE l.copy_id=c.id AND l.returned_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM reservations r WHERE r.copy_id=c.id AND r.status='ready_for_pickup')`;
export const coverProjection=compact=>compact
 ? `CASE WHEN ${hasCover} THEN '/api/books/' || d.book_id || '/cover?v=' || md5(d.cover) ELSE d.cover END`
 : 'd.cover';

export const searchPattern=value=>'%'+value.replace(/[\\%_]/g,'\\$&')+'%';
const counts=new WeakMap();

// Only pass a revision read in the same read-only transaction as the query.
// Waiters can share the result because the first query already owns a connection.
function atRevision(db,revision,key,read){
 if(revision===undefined)return read();
 let cache=counts.get(db);
 if(!cache){cache=new Map();counts.set(db,cache);}
 const entry=JSON.stringify([revision,key]);
 if(cache.has(entry))return cache.get(entry);
 const value=read();
 cache.set(entry,value);
 if(cache.size>128)cache.delete(cache.keys().next().value);
 value.catch(()=>{if(cache.get(entry)===value)cache.delete(entry);});
 return value;
}

export async function catalogRevision(db){
 return (await db.one('SELECT version FROM catalog_revision WHERE id=1')).version;
}

export function bookCount(db,revision){
 return atRevision(db,revision,'books',async()=>(await db.one('SELECT count(*) AS n FROM books')).n);
}

export function stockCounts(db,revision){
 return atRevision(db,revision,'stock',()=>db.one(`
  SELECT (SELECT count(*) FROM copies) AS copies,
   (SELECT count(*) FROM withdrawals) AS withdrawn,
   (SELECT count(*) FROM (
    SELECT copy_id FROM withdrawals
    UNION SELECT copy_id FROM loans WHERE returned_at IS NULL
    UNION SELECT copy_id FROM reservations WHERE status='ready_for_pickup'
   ) occupied) AS unavailable`));
}

export async function heroBooks(db){
 return db.all(`SELECT b.id,b.title,${coverProjection(true)} AS cover
  FROM (SELECT d.book_id FROM book_details d WHERE ${hasCover} ORDER BY random() LIMIT 2) picked
  JOIN books b ON b.id=picked.book_id JOIN book_details d ON d.book_id=b.id`);
}

export async function coverImage(db,id){
 const row=await db.one(`SELECT md5(d.cover) AS version,d.cover FROM book_details d WHERE d.book_id=? AND ${hasCover}`,id);
 return row&&{version:row.version,bytes:Buffer.from(row.cover.slice(coverPrefix.length),'base64')};
}

export async function catalog(db,q=new URLSearchParams(),revision){
 const search=(q.get('search')??'').trim().toLowerCase(),category=q.get('category')??'',sort=q.get('sort')??'title',page=Number(q.get('page')??1),limit=Number(q.get('limit')??12);
 if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>100||search.length>200||!['title','author','newest'].includes(sort))throw new LibraryError('Некоректні параметри каталогу.',400);
 const where=[],params=[];
 if(search){where.push("lower(b.title || ' ' || b.author || ' ' || b.isbn || ' ' || coalesce(b.code,'')) LIKE ? ESCAPE '\\'");params.push(searchPattern(search));}
 if(category){where.push('b.category=?');params.push(category);}
 if(q.get('available')==='1')where.push(`EXISTS(SELECT 1 FROM copies c WHERE c.book_id=b.id AND ${availableCopy})`);
 if(q.has('id')){const id=Number(q.get('id'));if(!Number.isSafeInteger(id)||id<1)throw new LibraryError('Некоректний ID.',400);where.push('b.id=?');params.push(id);}
 const clause=where.length?' WHERE '+where.join(' AND '):'';
 const filters=[search,category,q.get('available')==='1'];
 const total=!where.length?await bookCount(db,revision):await atRevision(db,q.has('id')?undefined:revision,filters,
  async()=>(await db.one('SELECT count(*) AS n FROM books b'+clause,...params)).n);
 if((page-1)*limit>=total)return {items:[],total,page,limit};
 const order=sort==='newest'?'b.id DESC':sort==='author'?'b.author,b.id':'b.title,b.id';
 const selection=`SELECT b.id FROM books b ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`;
 const selectionParams=[...params,limit,(page-1)*limit];
 // Cache only the ranked IDs. Details and cover versions are read from the current snapshot.
 const ids=search&&revision!==undefined&&!q.has('id')?await atRevision(db,revision,['page',filters,sort,page,limit],
  async()=>(await db.all(selection,...selectionParams)).map(row=>row.id)):null;
 const items=await db.all(`
  WITH page_books AS MATERIALIZED (
   ${ids?'SELECT unnest(?::int[]) AS id':selection}
  )
  SELECT b.*,d.description,${coverProjection(q.get('compact')==='1')} AS cover,d.year,
   (SELECT count(*) FROM copies c WHERE c.book_id=b.id AND NOT EXISTS(SELECT 1 FROM withdrawals w WHERE w.copy_id=c.id)) AS total,
   (SELECT count(*) FROM copies c WHERE c.book_id=b.id AND ${availableCopy}) AS available,
   (SELECT count(*) FROM reservations r WHERE r.book_id=b.id AND r.status='waiting') AS waiting
  FROM page_books JOIN books b ON b.id=page_books.id LEFT JOIN book_details d ON d.book_id=b.id
  ORDER BY ${order}`,...(ids?[ids]:selectionParams));
 return {items,total,page,limit};
}
