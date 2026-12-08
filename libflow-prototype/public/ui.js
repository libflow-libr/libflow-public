export const e=value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const paths={
 book:'M4 3h6a3 3 0 0 1 3 3v15a4 4 0 0 0-4-2H4V3Zm9 3a3 3 0 0 1 3-3h5v16h-4a4 4 0 0 0-4 2',
 grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
 heart:'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z',
 bookmark:'M6 3h12v18l-6-4-6 4V3Z',bell:'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4',
 search:'m21 21-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
 arrow:'M4 12h16m-6-6 6 6-6 6',back:'M20 12H4m6-6-6 6 6 6',plus:'M12 5v14M5 12h14',
 check:'m4 12 5 5L20 6',close:'m6 6 12 12M6 18 18 6',menu:'M4 6h16M4 12h16M4 18h16',
 user:'M20 21v-2a6 6 0 0 0-6-6h-4a6 6 0 0 0-6 6v2M16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
 users:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M17 3a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-4',
 clock:'M12 8v4l3 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
 calendar:'M5 5h14v16H5zM8 2v6M16 2v6M5 11h14',
 settings:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2',
 chart:'M4 3v18h17M8 17v-5M13 17V7M18 17V4',history:'M3 11a9 9 0 1 1 3 8M3 3v8h8M12 7v5l3 3',
 exchange:'M4 7h16l-4-4M20 17H4l4 4',logout:'M9 4H4v16h5M10 12h12m-5-5 5 5-5 5',
 info:'M12 11v6M12 7h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
 edit:'m16 3 5 5-13 13H3v-5L16 3ZM13 6l5 5',download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
 shield:'M12 2 3 6v6c0 5 9 10 9 10s9-5 9-10V6l-9-4Zm-4 10 3 3 5-6',
 list:'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
 spark:'m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3 3-7',
};
export const icon=(name,cls='')=>`<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]??paths.book}"/></svg>`;
export const button=(text,action,attrs='',cls='primary',ico='')=>`<button type="button" class="btn ${cls}" data-action="${action}" ${attrs}>${ico?icon(ico):''}${text}</button>`;
export const link=(text,route,cls='text-link')=>`<a class="${cls}" href="#/${route}">${text}</a>`;
export const badge=(text,type='neutral')=>`<span class="badge ${type}">${e(text)}</span>`;
export const empty=(title,description,ico='book',action='')=>`<div class="empty"><span class="empty-icon">${icon(ico)}</span><h3>${e(title)}</h3><p>${e(description)}</p>${action}</div>`;
export const heading=(eyebrow,title,subtitle='',action='')=>`<div class="page-heading"><div><div class="eyebrow">${e(eyebrow)}</div><h1>${e(title)}</h1>${subtitle?`<p>${e(subtitle)}</p>`:''}</div>${action}</div>`;
export const date=(value,zone='Europe/Kyiv',time=false)=>value?new Intl.DateTimeFormat('uk-UA',{timeZone:zone,...(time?{dateStyle:'medium',timeStyle:'short'}:{day:'numeric',month:'short',year:'numeric'})}).format(new Date(value.length===10?value+'T12:00:00Z':value)):'—';
export const field=(label,name,value='',type='text',attrs='')=>`<label class="field"><span>${e(label)}</span><input name="${name}" type="${type}" value="${e(value)}" ${attrs}></label>`;
export const notice=(text,kind='info')=>`<div class="notice ${kind}">${icon(kind==='success'?'check':'info')}<div>${text}</div></div>`;
export const initials=name=>String(name).split(' ').slice(0,2).map(s=>s[0]).join('');
export const cover=(book={id:1,title:'Ваша наступна книга',author:'LibFlow'},size='',lazy=false)=>{
 const url=e(book.cover);
 const variants=lazy&&book.cover?.startsWith('/api/books/')?` srcset="${url}&amp;size=card 1x, ${url} 2x"`:'';
 return book.cover?`<div class="cover uploaded ${size}"><img src="${url}"${variants} alt="Обкладинка: ${e(book.title)}"${lazy?' loading="lazy" decoding="async"':''}></div>`:`<div class="cover cover-${((book.id-1)%6)+1} ${size}" aria-hidden="true"><span class="cover-series">LIBFLOW · БІБЛІОТЕКА</span><span class="cover-author">${e(book.author)}</span><strong>${e(book.title)}</strong><span class="cover-art"><i></i><i></i><i></i></span><span class="cover-bottom">ЧИТАТИ. ВІДКРИВАТИ. ВІДЧУВАТИ.</span></div>`;
};
export const stats=items=>`<div class="stats">${items.map(([label,value,detail,ico])=>`<article class="stat"><div><span>${e(label)}</span><strong>${value}</strong><small>${e(detail)}</small></div><span class="stat-icon">${icon(ico)}</span></article>`).join('')}</div>`;
export const table=(headers,rows)=>`<div class="table-scroll"><table><thead><tr>${headers.map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
export const statusLabel={waiting:'У черзі',ready_for_pickup:'Готова до отримання',available:'Доступний',reserved:'Зарезервований',loaned:'На руках',written_off:'Списаний'};
