import {api,session} from './api.js';
import {shell,page,bookDetail,bookForm,issueForm,issueBookOptions,issueReaderOptions,copyList,readerDetail,reportData,titles,intervalFields,chooseHeroSlogan,heroCovers} from './views.js';
import {e,icon,button,date,field,notice} from './ui.js';
import {normalizePhone,phoneError} from './phone.js';

const $=selector=>document.querySelector(selector);
let state,requestVersion=0,busy=false,dirty=false,connected=true,modalContext=null,confirmAction=null,coverData,searchTimer,toastTimer,refreshPending=false;
let dialogVersion=0;
let lastShell='',lastPage='';
const hero={slogan:chooseHeroSlogan(),books:[]};let heroLoad;
const current=()=>{const [path,query='']=(location.hash.slice(2)||'catalog').split('?');return {route:path,q:new URLSearchParams(query)};};
function toast(message,error=false){const el=$('#toast');el.className=error?'visible error':'visible';el.innerHTML=`${icon(error?'info':'check')}<span>${e(message)}</span>`;clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.className='',5500);}
function render(full=false,keepFocus=false,skipUnchanged=false){
 if(!state)return;
 const {route,q}=current();
 const updateShell=full||!$('#main');
 const shellMarkup=updateShell?shell(state,route):lastShell;
 const pageMarkup=page(state,route,q,hero);
 if(!skipUnchanged||shellMarkup!==lastShell||pageMarkup!==lastPage){
  const focused=document.activeElement,filter=keepFocus?focused?.dataset.filter:null,selection=filter&&['search','text'].includes(focused.type)?focused.selectionStart:null;
  if(updateShell)$('#app').innerHTML=shellMarkup;
  $('#main').innerHTML=pageMarkup;lastShell=shellMarkup;lastPage=pageMarkup;
  document.title=`${titles[route]??'Сторінка'} — LibFlow`;
  if(filter){const input=document.querySelector(`[data-filter="${filter}"]`);input?.focus({preventScroll:true});if(selection!==null)input?.setSelectionRange(selection,selection);}
 }
 if(route==='catalog'&&!heroLoad){
  heroLoad=api.heroBooks().then(({items})=>{
   hero.books=items;
   const covers=$('#hero-covers');
   if(covers)covers.innerHTML=heroCovers(items);
  }).catch(()=>{heroLoad=undefined;});
 }
 updateConnection();
}
function updateConnection(){
 const el=$('#connection');if(el){el.classList.toggle('offline',!connected);el.innerHTML=`<i></i>${connected?'Наживо':'Підключення…'}`;}
 const banner=$('#network-banner');if(banner){banner.hidden=connected;banner.innerHTML=notice('З’єднання втрачено. Показано останні отримані дані. '+button('Повторити','retry','','text-button'),'warning');}
}
async function load({full=false,quiet=false}={}){
 const version=++requestVersion;
 try{
   const next=await api.state();if(version!==requestVersion)return;
   state=next;connected=true;
   if(full||!dirty){render(true,true,!full);refreshModal();}else updateConnection();
 }catch(error){
   if(version!==requestVersion)return;connected=false;
   if(!state)$('#app').innerHTML=`<div class="boot error-page">${icon('info')}<h1>Не вдалося відкрити бібліотеку</h1><p>${e(error.message)}</p>${button('Повторити спробу','retry','','primary')}</div>`;
   else{updateConnection();if(!quiet)toast(error.message,true);}
 }
}
function refreshModal(){
 if(!$('#modal').open)return;
 if(modalContext?.type==='book'){const b=state.books.find(b=>b.id===modalContext.id);if(b)$('#modal-body').innerHTML=bookDetail(state,b);}
 if(modalContext?.type==='copies'||modalContext?.type==='reader')openStaffDetail(modalContext.type,modalContext.id,modalContext.page,true);
 if(modalContext?.type==='issue')loadIssueCopies();
}
function modal(html,context=null){
 ++dialogVersion;
 const dialog=$('#modal');modalContext=context;
 dialog.innerHTML=`<button class="modal-close icon-button" data-action="close" aria-label="Закрити вікно">${icon('close')}</button><div id="modal-body">${html}</div>`;
 dialog.classList.toggle('wide',['book','edit-book','reader','copies'].includes(context?.type));
 if(!dialog.open)dialog.showModal();
 dialog.querySelector('h2')?.setAttribute('tabindex','-1');dialog.querySelector('h2')?.focus();
}
function close(){ ++dialogVersion;if($('#modal').open)dirty=false;$('#modal').close();modalContext=null;confirmAction=null;coverData=undefined; }
function confirm(title,description,callback,{reason=false,label='Підтвердити',danger=false}={}){
 confirmAction=callback;
 modal(`<h2 id="modal-title">${e(title)}</h2><p class="confirm-description">${description}</p><form id="confirm-form" class="form-stack">${reason?'<label class="field"><span>Причина</span><textarea name="reason" rows="3" required maxlength="500" placeholder="Коротко опишіть причину"></textarea></label>':''}<p class="form-error" role="alert"></p><div class="form-actions">${button('Назад','close','','secondary')}<button type="submit" class="btn ${danger?'danger':'primary'}">${label}</button></div></form>`,{type:'confirm'});
}
function renderWishlist(bookId){
 const button=document.querySelector(`.wish-button[data-id="${Number(bookId)}"]`);
 const book=state.books.find(entry=>entry.id===Number(bookId));
 if(button&&book){
  const saved=state.wishlist.includes(book.id);
  button.classList.toggle('saved',saved);
  button.setAttribute('aria-pressed',String(saved));
  button.setAttribute('aria-label',`${saved?'Прибрати з':'Додати до'} бажаного: ${book.title}`);
 }
 refreshModal();
}
async function mutate(action,payload={},form=null,{closeOnSuccess=true}={}){
 if(busy)return false;busy=true;
 const submit=form?.querySelector('[type="submit"]');if(submit){submit.disabled=true;submit.dataset.label=submit.innerHTML;submit.textContent='Зберігаємо…';}
 if(form?.querySelector('.form-error'))form.querySelector('.form-error').textContent='';
 try{
   const result=await api.action(action,payload);++requestVersion;state=result.state??{...state,wishlist:result.patch.wishlist};dirty=false;
   if(closeOnSuccess&&$('#modal').open)close();
   if(result.patch&&current().route==='catalog')renderWishlist(payload.bookId);
   else {render(!result.patch);if(!closeOnSuccess)refreshModal();}
   toast(result.message);return true;
 }catch(error){
   if(form?.querySelector('.form-error'))form.querySelector('.form-error').textContent=error.message;else toast(error.message,true);
   await load({quiet:true});return false;
 }finally{
  busy=false;
  if(submit?.isConnected){
   submit.disabled=false;submit.innerHTML=submit.dataset.label;
   if(form.id==='issue-form')updateIssue();
  }
  if(refreshPending){refreshPending=false;load({quiet:true});}
 }
}
function navigate(route){close();dirty=false;location.hash='/'+route;}
function filter(key,value){
 const {route,q}=current();if(value)q.set(key,value);else q.delete(key);if(key!=='page')q.delete('page');
 history.replaceState(null,'','#/'+route+(q.size?'?'+q:''));dirty=false;
 if(route==='catalog'||state.actor.role==='librarian')load({quiet:true});else render(false,true);
}
function switchUser(){navigate(state.account&&!state.account.complete?'complete':state.actor.role==='guest'?'login':'profile');}
let unsubscribe;
function connectEvents(){unsubscribe?.();unsubscribe=api.subscribe(()=>{if(!busy)load({quiet:true});else refreshPending=true;},value=>{connected=value;updateConnection();});}
async function authenticate(action,data,form){
 if(busy)return;busy=true;const submit=form?.querySelector('[type="submit"]');if(submit){submit.disabled=true;submit.dataset.label=submit.innerHTML;submit.textContent=action==='register'?'Створюємо обліковий запис…':'Зачекайте…';}
 try{const result=await api.auth(action,data);state=result.state;dirty=false;requestVersion++;render(true);connectEvents();toast(result.message);return true;}
 catch(error){if(form?.querySelector('.form-error'))form.querySelector('.form-error').textContent=error.message;else toast(error.message,true);return false;}
 finally{busy=false;if(submit?.isConnected){submit.disabled=false;submit.innerHTML=submit.dataset.label;}}
}
async function findBook(bookId){
 return state.books.find(book=>book.id===bookId)??await api.book(bookId);
}

async function openStaffDetail(type,id,page=1,refresh=false){
 const version=++dialogVersion;
 try{
  let html;
  if(type==='copies'){
   const [book,result]=await Promise.all([findBook(id),api.staffCopies({bookId:id,page})]);
   html=copyList({...state,copies:result.items,pagination:result},book);
  }else{
   const result=await api.staffReader(id,page);
   html=readerDetail({...state,loans:result.history.items,pagination:result.history},result.reader);
  }
  if(version!==dialogVersion)return;
  if(refresh)$('#modal-body').innerHTML=html;
  else modal(html,{type,id,page});
 }catch(error){if(version===dialogVersion&&!refresh)toast(error.message,true);}
}

async function openIssue(bookId,userId){
 const version=++dialogVersion;
 try{
  const [booksPage,readersPage,book,readerPage]=await Promise.all([
   api.books(),api.staffReaders({eligible:1}),bookId?findBook(bookId):null,userId?api.staffReaders({eligible:1,id:userId}):null
  ]);
  if(version!==dialogVersion)return;
  const readers=[...readersPage.items],books=[...booksPage.items],reader=readerPage?.items[0];
  if(book&&!books.some(item=>item.id===book.id))books.unshift(book);
  if(reader&&!readers.some(item=>item.id===reader.id))readers.unshift(reader);
  modal(issueForm({...state,workspace:true,books,readers},bookId,userId),
   {type:'issue',readers,books,lookups:{},timers:{},copyRequest:0,loading:false});
  await loadIssueCopies();
 }catch(error){if(version===dialogVersion)toast(error.message,true);}
}

function updateIssue(){
 const form=$('#issue-form');if(!form||modalContext?.type!=='issue')return;
 const userId=Number(form.elements.userId.value);
 const days=Number(form.elements.days.value),d=new Date(state.today+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);
 const validDays=Number.isInteger(days)&&days>0&&days<=3650;
 const count=modalContext.readers.find(u=>u.id===userId)?.active_loans??0;
 $('#issue-summary').textContent=validDays?`Повернути до: ${date(d.toISOString().slice(0,10),state.settings.timeZone)} · На руках у читача: ${count} / 2.`:'Вкажіть коректний строк видачі.';
 form.querySelector('[type="submit"]').disabled=!validDays||!form.elements.copyId.value||modalContext.loading||busy;
}

async function loadIssueCopies(){
 const form=$('#issue-form'),context=modalContext;if(!form||context?.type!=='issue')return;
 const version=++context.copyRequest,select=form.elements.copyId,previous=select.value;
 const bookId=Number(form.elements.bookId.value),userId=Number(form.elements.userId.value);
 const status=$('#issue-copy-status');context.loading=true;
 status.textContent=bookId&&userId?'Завантажуємо примірники…':'Оберіть читача й книгу.';
 select.disabled=true;
 updateIssue();
 try{
  const result=bookId&&userId?await api.staffCopies({bookId,readerId:userId,search:form.elements.issueCopySearch.value}):{items:[]};
  if(modalContext!==context||version!==context.copyRequest)return;
  select.innerHTML=result.items.length?result.items.map(c=>`<option value="${c.id}">${e(c.inventory)} · примірник №${c.number}${c.reserved_for===userId?' · резерв читача':''}</option>`).join('')
   :'<option value="">Немає доступних примірників</option>';
  if(result.items.some(c=>String(c.id)===previous))select.value=previous;
  status.textContent=result.hasNext?'Уточніть пошук за інвентарним номером, щоб побачити інші примірники.':'';
 }catch(error){
  if(modalContext!==context||version!==context.copyRequest)return;
  select.innerHTML='<option value="">Примірники недоступні</option>';
  status.textContent=error.message;
 }finally{
  if(modalContext===context&&version===context.copyRequest){
   context.loading=false;select.disabled=false;updateIssue();
  }
 }
}

function filterIssue(input){
 const context=modalContext,name=input.name;
 if(context?.type!=='issue')return;
 const book=name==='issueBookSearch',copy=name==='issueCopySearch';
 const version=(context.lookups[name]??0)+1;context.lookups[name]=version;
 const form=input.form,value=input.value;
 ++context.copyRequest;
 form.elements.copyId.value='';
 updateIssue();
 clearTimeout(context.timers[name]);
 context.timers[name]=setTimeout(async()=>{
  if(modalContext!==context||version!==context.lookups[name])return;
  if(copy){await loadIssueCopies();return;}
  try{
   const result=book?await api.books(value):await api.staffReaders({eligible:1,search:value});
   if(modalContext!==context||version!==context.lookups[name])return;
   const select=form.elements[book?'bookId':'userId'],previous=Number(select.value);
   context[book?'books':'readers']=result.items;
   select.innerHTML=book?issueBookOptions(result.items,previous):issueReaderOptions(result.items,previous);
   await loadIssueCopies();
  }catch(error){if(modalContext===context&&version===context.lookups[name])$('#issue-copy-status').textContent=error.message;}
 },220);
}
async function readCover(file){
 if(!file)return undefined;
 if(file.size>5*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('Оберіть JPG, PNG або WebP до 5 МБ.');
 let bitmap;try{bitmap=await createImageBitmap(file);}catch{throw new Error('Файл не вдалося прочитати як зображення.');}bitmap.close();
 return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('Не вдалося прочитати файл.'));reader.readAsDataURL(file);});
}

document.addEventListener('click',async event=>{
 const el=event.target.closest('[data-action]');
 if(!el){
   const anchor=event.target.closest('a[href^="#"]');
   if(anchor?.getAttribute('href').startsWith('#/')){close();dirty=false;}
   else if(anchor){event.preventDefault();const target=document.getElementById(anchor.getAttribute('href').slice(1));target?.scrollIntoView({behavior:'smooth'});target?.focus({preventScroll:true});}
   return;
 }
 const action=el.dataset.action,id=Number(el.dataset.id);
 if(action==='close'){close();return;}
 if(action==='retry'){await load({full:!state});return;}
 if(action==='menu'){const open=document.body.classList.toggle('menu-open');document.querySelector('.mobile-menu')?.setAttribute('aria-expanded',String(open));if(open)document.querySelector('#sidebar nav a')?.focus();return;}
 if(busy){toast('Зачекайте на завершення поточної дії.');return;}
 if(action==='add-interval'){
   const list=el.closest('.day-hours').querySelector('.intervals');if(list.children.length>=4){toast('Максимум 4 робочі інтервали на день.',true);return;}
   list.insertAdjacentHTML('beforeend',intervalFields(Number(el.dataset.day),'14:00','18:00'));dirty=true;return;
 }
 if(action==='remove-interval'){
   const interval=el.closest('.work-interval');if(interval.parentElement.children.length===1){toast('Залиште один інтервал або позначте день неробочим.',true);return;}
   interval.remove();dirty=true;return;
 }
 if(!state)return;
 if(action==='switch-user'){switchUser();return;}
 if(action==='logout'){if(await authenticate('logout',{}))navigate('login');return;}
 if(action==='link-google'){
  modal(`<h2 id="modal-title">Прив’язати Google</h2><p class="confirm-description">Підтвердьте поточний пароль LibFlow, а потім виберіть Google-акаунт із тією самою підтвердженою поштою.</p><form id="google-link-form" class="form-stack">${field('Поточний пароль','currentPassword','','password','required maxlength="256" autocomplete="current-password"')}<p class="form-error" role="alert"></p><div class="form-actions">${button('Скасувати','close','','secondary')}<button type="submit" class="btn primary">Продовжити з Google</button></div></form>`);return;
 }
 if(action==='delete-account'){
  if(!state.account?.hasPassword){modal(`<h2 id="modal-title">Встановіть пароль</h2><p class="confirm-description">Для підтвердження видалення облікового запису Google спочатку встановіть пароль через відновлення доступу.</p><div class="form-actions"><a class="btn primary" href="#/forgot">Відновити доступ</a></div>`);return;}
  modal(`<h2 id="modal-title">Видалити обліковий запис?</h2><p class="confirm-description">Дію неможливо скасувати. Активне бронювання буде скасовано, а доступ і контактні дані — видалено. Якщо у вас є книги, спочатку поверніть їх до бібліотеки. Історія обігу залишиться без контактних даних; старі резервні копії зберігаються за графіком.</p><form id="delete-account-form" class="form-stack">${field('Поточний пароль','currentPassword','','password','required autocomplete="current-password"')}<label class="check-field"><input type="checkbox" required>Я розумію, що обліковий запис буде видалено</label><p class="form-error" role="alert"></p><div class="form-actions">${button('Назад','close','','secondary')}<button type="submit" class="btn danger">Видалити обліковий запис</button></div></form>`);return;
 }
 if(action==='book-detail'){let b=state.books.find(b=>b.id===id);if(!b){try{b=await api.book(id);state.books.push(b);}catch(error){toast(error.message,true);return;}}if(b)modal(bookDetail(state,b),{type:'book',id});return;}
 if(action==='category'){filter('category',el.dataset.value);return;}
 if(action==='category-delete-ask'){
   const select=$('#book-category'),feedback=$('#category-feedback');feedback.textContent='';
   if(!select?.value){feedback.textContent='Оберіть категорію для видалення.';return;}
   $('#category-delete-confirm').hidden=false;return;
 }
 if(action==='category-delete-cancel'){$('#category-delete-confirm').hidden=true;return;}
 if(action==='category-add'||action==='category-delete'){
   const form=$('#book-form'),select=$('#book-category'),input=$('#new-category'),feedback=$('#category-feedback');
   const name=action==='category-add'?input.value.trim():select.value;
   if(!name){feedback.textContent=action==='category-add'?'Введіть назву категорії.':'Оберіть категорію для видалення.';return;}
   if(await mutate(action,{name},form,{closeOnSuccess:false})){
     const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Оберіть категорію';
     select.replaceChildren(placeholder,...state.categories.map(category=>{const option=document.createElement('option');option.value=category;option.textContent=category;return option;}));
     select.value=action==='category-add'?name:'';input.value='';$('#category-delete-confirm').hidden=true;feedback.textContent='';dirty=true;
   }
   return;
 }
 if(action==='page'){
  filter('page',el.dataset.page);
  ($('#catalog-results')??$('#main'))?.scrollIntoView({behavior:'smooth'});
  return;
 }
 if(action==='modal-page'&&['copies','reader'].includes(modalContext?.type)){
  await openStaffDetail(modalContext.type,modalContext.id,Number(el.dataset.page));return;
 }
 if(action==='clear-filters'){history.replaceState(null,'','#/'+current().route);await load({quiet:true});return;}
 if(action==='wishlist'){await mutate('wishlist',{bookId:id},null,{closeOnSuccess:false});return;}
 if(action==='reserve'){
   const b=state.books.find(b=>b.id===id);
   confirm(b.available?'Забронювати книгу?':'Стати в чергу?',`<b>${e(b.title)}</b>. ${b.available?'Після готовності та повідомлення в застосунку матимете 3 робочі дні на отримання.':'Сповістимо в застосунку, щойно примірник буде готовий.'}`,form=>mutate('reserve',{bookId:id},form),{label:b.available?'Забронювати':'Стати в чергу'});return;
 }
 if(action==='renew'){await mutate('renew',{loanId:id});return;}
 if(action==='return'){
   const l=state.loans.find(l=>l.id===id);confirm('Підтвердити повернення?',`Примірник <b>${e(l.inventory)}</b>, «${e(l.title)}». Після повернення він автоматично перейде наступному читачеві в черзі.`,form=>mutate('return',{loanId:id},form),{label:'Книгу отримано'});return;
 }
 if(action==='cancel'){
   confirm('Скасувати бронювання?','Ваше місце в черзі буде втрачено. Готовий примірник передамо наступному читачеві.',form=>mutate('cancel',{reservationId:id,reason:new FormData(form).get('reason')??''},form),{reason:state.actor.role==='librarian',label:'Скасувати бронювання',danger:true});return;
 }
 if(action==='issue'){await openIssue(Number(el.dataset.book),Number(el.dataset.user));return;}
 if(action==='edit-book'){
  const version=++dialogVersion;
  try{
   const book=id?await findBook(id):undefined;
   if(version===dialogVersion){coverData=undefined;modal(bookForm(state,book),{type:'edit-book',id});}
  }catch(error){if(version===dialogVersion)toast(error.message,true);}
  return;
 }
 if(action==='copies'||action==='reader'){await openStaffDetail(action,id);return;}
 if(action==='withdraw'){confirm('Списати примірник?','Примірник зникне з доступного фонду. Історія видач збережеться.',form=>mutate('withdraw',{copyId:id,reason:new FormData(form).get('reason')},form),{reason:true,label:'Списати',danger:true});return;}
 if(action==='read'||action==='read-all'){await mutate('read',action==='read-all'?{all:true}:{id});return;}
 if(action==='advance'){confirm('Змінити тестовий час?',`Перемістимо дату на ${el.dataset.days} дн. Строки бронювань буде перевірено автоматично.`,form=>mutate('advance',{days:Number(el.dataset.days)},form));return;}
 if(action==='reset-demo'){confirm('Відновити початкові тестові дані?','Буде видалено зміни цієї локальної демонстрації: додані книги, видачі, бажане, контакти та журнал. Початковий набір і поточна реальна дата відновляться.',form=>mutate('reset',{},form),{label:'Скинути демонстрацію',danger:true});return;}
 if(action==='password'){const input=el.parentElement.querySelector('input');input.type=input.type==='password'?'text':'password';el.textContent=input.type==='password'?'Показати':'Сховати';el.setAttribute('aria-label',el.textContent+' пароль');return;}
 if(action==='google'){location.href='/api/auth/google';return;}
 if(action==='export-report'){
   const r=reportData(state,current().q);
   const cell=v=>{let text=String(v);if(/^[=+@-]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
   const rows=[['LibFlow — статистика',r.from,r.to],['Видано',r.issuedCount],['Повернуто',r.returnedCount],[],['Книга','Автор','Видач'],...r.ranking.map(b=>[b.title,b.author,b.count])];
   const blob=new Blob(['\uFEFF'+rows.map(row=>row.map(cell).join(';')).join('\r\n')],{type:'text/csv;charset=utf-8;'});
   const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`LibFlow_${r.from}_${r.to}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('Звіт підготовлено до завантаження.');
 }
});

document.addEventListener('input',event=>{
 if(event.target.matches('form input, form textarea, form select'))dirty=true;
 if(event.target.matches('input[type="tel"][name="phone"]'))event.target.setCustomValidity('');
 if(event.target.dataset.filter==='search'){clearTimeout(searchTimer);const value=event.target.value;searchTimer=setTimeout(()=>filter('search',value),220);}
 if(event.target.closest('#issue-form')){
  if(['issueReaderSearch','issueBookSearch','issueCopySearch'].includes(event.target.name))filterIssue(event.target);
  else updateIssue();
 }
});
document.addEventListener('change',async event=>{
 const el=event.target;
 if(el.id==='book-category'&&$('#category-delete-confirm'))$('#category-delete-confirm').hidden=true;
 if(el.dataset.filter&&el.dataset.filter!=='search')filter(el.dataset.filter,el.type==='checkbox'?(el.checked?'1':''):el.value);
 if(el.closest('#issue-form')){
  if(el.name==='bookId'||el.name==='userId')await loadIssueCopies();
  else updateIssue();
 }
 if(el.name==='weekdays') { el.closest('.workday').querySelector('.day-hours').hidden=!el.checked;dirty=true; }
 if(el.name==='cover'){
   const error=el.form.querySelector('.form-error');error.textContent='';
   try{coverData=await readCover(el.files[0]);$('#cover-preview').innerHTML=coverData?`<img class="upload-preview" alt="Попередній перегляд обкладинки" src="${coverData}">`:'';}
   catch(err){coverData=undefined;el.value='';error.textContent=err.message;}
 }
});
document.addEventListener('submit',async event=>{
 event.preventDefault();const form=event.target,formId=form.getAttribute('id');if(!form.reportValidity())return;
 const phone=form.elements.namedItem('phone');
 if(phone&&!normalizePhone(phone.value)){
  phone.setCustomValidity(phoneError);phone.reportValidity();return;
 }
 const data=Object.fromEntries(new FormData(form));
 if(formId==='confirm-form'){await confirmAction?.(form);return;}
 if(formId==='google-link-form'){
  const submit=form.querySelector('button[type="submit"]'),feedback=form.querySelector('.form-error');
  if(submit.disabled)return;
  submit.disabled=true;feedback.textContent='';
  try{location.assign((await api.linkGoogle(data.currentPassword)).url);}
  catch(error){feedback.textContent=error.message;submit.disabled=false;}
  return;
 }
 if(formId==='delete-account-form'){if(await authenticate('delete-account',{currentPassword:data.currentPassword},form))navigate('login');return;}
 if(formId==='profile-form'||formId==='reader-form'){await mutate('profile',data,form);return;}
 if(formId==='issue-form'){
  const {userId,bookId,copyId,days,approved}=data;
  await mutate('issue',{readerId:userId,bookId,copyId,days,approved:approved==='on'},form);return;
 }
 if(formId==='book-form'){
   const payload={...data,id:data.id?Number(data.id):undefined,cover:data.removeCover==='on'?'':coverData};delete payload.removeCover;
   await mutate('book',payload,form);return;
 }
 if(formId==='settings-form'){
   const fd=new FormData(form),weekdays=fd.getAll('weekdays').map(Number),weeklyHours={};
   for(const day of weekdays){const opens=fd.getAll(`open-${day}`),closes=fd.getAll(`close-${day}`);weeklyHours[day]=opens.map((start,i)=>({start,end:closes[i]}));}
   await mutate('settings',{weekdays,weeklyHours,closedDates:data.closedDates,timeZone:data.timeZone,closeTime:'18:00'},form);return;
 }
 if(formId==='report-form'){
   if(data.from>data.to){form.querySelector('.form-error').textContent='Початок періоду має бути не пізніше завершення.';return;}
   navigate('reports?'+new URLSearchParams(data));return;
 }
 if(formId==='auth-form'){
   const mode=form.dataset.mode;
   if(['reset','password'].includes(mode)&&data.password!==data.confirm){form.querySelector('.form-error').textContent='Паролі не збігаються.';return;}
   if(await authenticate(mode==='complete'?'profile':mode,data,form)){
    if(mode==='register')navigate('registration-pending');
    else if(['forgot','resend'].includes(mode))navigate('verify');
    else if(['password','reset'].includes(mode))navigate('login');
    else if(mode==='verify')navigate(state.account?.complete?'catalog':'login');
    else navigate(state.account&&!state.account.complete?'complete':state.actor.role==='librarian'?'dashboard':'catalog');
   }
 }

});
$('#modal').addEventListener('cancel',()=>{++dialogVersion;dirty=false;modalContext=null;confirmAction=null;coverData=undefined;});
$('#modal').addEventListener('close',event=>{if(!event.target.open)event.target.replaceChildren();});
$('#modal').addEventListener('click',event=>{if(event.target===$('#modal')){const r=event.target.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)close();}});
window.addEventListener('hashchange',()=>{close();dirty=false;clearTimeout(searchTimer);document.body.classList.remove('menu-open');render(true);load({quiet:true});window.scrollTo(0,0);$('#main')?.focus({preventScroll:true});});
window.addEventListener('keydown',event=>{if(event.key==='Escape'&&document.body.classList.contains('menu-open')){document.body.classList.remove('menu-open');document.querySelector('.mobile-menu')?.setAttribute('aria-expanded','false');document.querySelector('.mobile-menu')?.focus();}});
window.addEventListener('focus',()=>{if(!busy)load({quiet:true});});
if(!location.hash)history.replaceState(null,'','#/catalog');
await load({full:true});
connectEvents();
