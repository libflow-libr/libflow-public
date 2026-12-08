import sharp from 'sharp';
import {LibraryError} from './library.mjs';
export function thumbnail(bytes,{card=false}={}){
 return sharp(bytes,{limitInputPixels:24000000,failOn:'warning'})
  .resize({width:card?180:360,height:card?270:540,fit:'inside',withoutEnlargement:true})
  .webp({quality:76}).toBuffer();
}
export async function validateCover(value){
 if(value==='')return '';
 if(typeof value!=='string')throw new LibraryError('Некоректна обкладинка.',400);
 const match=/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
 if(!match)throw new LibraryError('Обкладинка: JPG, PNG або WebP.',400);
 const buffer=Buffer.from(match[2],'base64');
 if(!buffer.length||buffer.length>5*1024*1024)throw new LibraryError('Обкладинка має бути до 5 МБ.',400);
 try{
  const image=sharp(buffer,{limitInputPixels:24000000,failOn:'warning'});
  const metadata=await image.metadata();
  if(metadata.format!==match[1] || (metadata.pages??1)>1)throw new Error('format');
  // Full decoding, dimension limit and re-encoding strip metadata and embedded content.
  const output=await image.rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).webp({quality:85}).toBuffer();
  return 'data:image/webp;base64,'+output.toString('base64');
 }catch{throw new LibraryError('Зображення пошкоджене або має завеликі розміри.',400);}
}
