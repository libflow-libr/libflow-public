export const phoneHint='10–15 цифр. Наприклад, +380 67 123 45 67.';
export const phoneError='Перевірте номер телефону. '+phoneHint;

export function normalizePhone(value){
 const number=String(value??'').replace(/[\s()-]/g,'').replace(/^00/,'+');
 if(!number)return '';
 return /^\+?\d{10,15}$/.test(number)?'+'+number.replace(/^\+/,''):null;
}
