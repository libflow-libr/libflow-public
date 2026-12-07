export class ApiError extends Error {constructor(message,status){super(message);this.status=status;}}
let csrf='',actor=0;
export const session={get id(){return actor;}};
export function validateState(state){
 if(!Array.isArray(state?.books)||state.books.some(b=>!b.code)||!Array.isArray(state?.copies)||state.copies.some(c=>!Number.isInteger(c.number)||c.number<1))throw new ApiError('Запущено попередню версію сервера LibFlow. Закрийте його вікно та запустіть застосунок знову.',409);
 csrf=state.auth?.csrf??'';actor=state.account?.id??state.actor.id;return state;
}
async function request(path,options={}){
 let response;try{response=await fetch(path,{...options,credentials:'same-origin',headers:{...options.headers,'X-CSRF-Token':csrf},signal:AbortSignal.timeout(20000)});}
 catch{throw new ApiError('Немає зв’язку з бібліотекою. Перевірте сервер і повторіть спробу.',0);}
 const data=await response.json();if(!response.ok)throw new ApiError(data.error??'Не вдалося виконати запит.',response.status);return data;
}
const pending=new Map();
const query=()=>{
 const [view,raw]=typeof location==='undefined'?['catalog','']:location.hash.slice(2).split('?');
 const allowed=['search','category','sort','page','available','tab','from','to'];
 const filters=new URLSearchParams([...new URLSearchParams(raw)].filter(([key])=>allowed.includes(key)));
 filters.set('compact','1');filters.set('view',view||'catalog');
 return filters.toString();
};
export const api={
 state:async()=>validateState(await request('/api/state?'+query())),
 heroBooks:()=>request('/api/hero-books'),
 book:id=>request('/api/books/'+id+'?compact=1'),
 books:(search='')=>request('/api/books?'+new URLSearchParams({search,limit:'50',compact:'1'})),
 staffReaders:(params)=>request('/api/staff/readers?'+new URLSearchParams(params)),
 staffReader:(id,page)=>request('/api/staff/readers/'+id+'?'+new URLSearchParams({page})),
 staffCopies:(params)=>request('/api/staff/copies?'+new URLSearchParams(params)),
 linkGoogle:currentPassword=>request('/api/auth/google/link',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({currentPassword})}),
 auth:async(action,data={})=>{const r=await request('/api/auth/'+action+'?'+query(),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});validateState(r.state);pending.clear();return r;},
 action:async(action,payload={})=>{
  const body=JSON.stringify({action,payload}),signature=actor+':'+body;
  const key=pending.get(signature)??crypto.randomUUID();pending.set(signature,key);
  try{
   const suffix=action==='wishlist'?'&delta=1':'';
   const r=await request('/api/action?'+query()+suffix,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},body});
   if(r.state)validateState(r.state);
   else if(action!=='wishlist'||!Array.isArray(r.patch?.wishlist)||!r.patch.wishlist.every(Number.isSafeInteger))throw new ApiError('Некоректні дані бажаного.',500);
   pending.delete(signature);return r;
  }
  catch(e){if(e.status>=400&&e.status<500)pending.delete(signature);throw e;}
 },
 subscribe:(onChange,onConnection)=>{
  const stream=new EventSource('/api/events');let fallback;
  stream.addEventListener('change',onChange);
  stream.onopen=()=>{clearInterval(fallback);fallback=null;onConnection(true);onChange();};
  stream.onerror=()=>{if(!fallback){onChange();fallback=setInterval(onChange,1500);}};
  return()=>{clearInterval(fallback);stream.close();};
 }
};
