import test from 'node:test';
import assert from 'node:assert/strict';
import {heroSlogans,chooseHeroSlogan,heroCovers,page} from '../public/views.js';

test('banner renders five possible slogans and accepts separately loaded covers',()=>{
 assert.equal(heroSlogans.length,5);
 assert.equal(new Set(heroSlogans.map((_,i)=>chooseHeroSlogan(()=>i/5).join(' '))).size,5);
 const books=[{id:61,title:'Книга 61',cover:'image-61'},{id:62,title:'Книга 62',cover:'image-62'}];
 const s={actor:{role:'guest'},books:[],wishlist:[],categories:[],totals:{books:81},catalog:{items:[],page:1,total:0,limit:12}};
 const html=page(s,'catalog',new URLSearchParams(),{slogan:heroSlogans[1],books});
 assert.match(html,/Нова історія\.<br>Нові враження\./);
 assert.match(html,/src="image-61"/);assert.match(html,/src="image-62"/);
 assert.equal(heroCovers([]),'');
 assert.match(page(s,'catalog',new URLSearchParams()),/id="hero-covers"><\/div>/);
});
