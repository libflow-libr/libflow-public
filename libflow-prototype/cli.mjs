import {createInterface as readline} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {stdin,stdout} from 'node:process';
import {configuration} from './config.mjs';
import {Database} from './database.mjs';
import {FrontendLibrary} from './frontend-library.mjs';
import {Auth} from './auth.mjs';
import {importSqlite} from './import-sqlite.mjs';
import {backup,restore} from './backup.mjs';

let db;
try{
 const config=await configuration(),command=process.argv[2]??'setup';
 db=await Database.open({databaseUrl:config.databaseUrl,dataDir:config.databasePath});
 if(command==='restore'){
  if(!process.argv[3])throw new Error('Вкажіть шлях до копії. Цільова БД має бути порожньою.');
  await restore(db,process.argv[3]);console.log('Копію відновлено в порожню базу.');
 }else{
  await importSqlite(db,config.legacyPath);const lib=new FrontendLibrary(db);await lib.initialize();
  if(command==='backup')console.log('Резервну копію збережено:',await backup(db,config.backupDirectory));
  else if(command==='setup'){
   if(await db.one("SELECT u.id FROM users u JOIN accounts a ON a.user_id=u.id WHERE u.role='librarian'"))console.log('Обліковий запис бібліотекаря вже налаштовано.');
   else{
    if(!stdin.isTTY)throw new Error('Для першого налаштування відкрийте термінал і виконайте npm run setup.');
    let muted=false;const output=new Writable({write(chunk,encoding,callback){if(!muted)stdout.write(chunk,encoding);callback();}});
    const rl=readline({input:stdin,output,terminal:true});
    try{
     console.log('Перший запуск: створіть службовий обліковий запис бібліотекаря. Читачі реєструються на сайті самостійно.');
     const name=await rl.question('Ім’я: '),email=await rl.question('Email: '),phone=await rl.question('Телефон: ');
     stdout.write('Пароль (від 10 символів; введення приховане): ');muted=true;const password=await rl.question('');muted=false;stdout.write('\n');
     stdout.write('Повторіть пароль: ');muted=true;const confirm=await rl.question('');muted=false;stdout.write('\n');
     if(password!==confirm)throw new Error('Паролі не збігаються. Запустіть налаштування ще раз.');
     await new Auth(db,null,config).bootstrap({name,email,phone,password});console.log('Бібліотекаря створено. Увійдіть із вказаними email і паролем.');
    }finally{muted=false;rl.close();}
   }
  }else throw new Error('Команди: setup, backup, restore <файл>.');
 }
}catch(e){console.error(e.code==='23505'?'Email або телефон уже використовується.':e.message);process.exitCode=1;}finally{await db?.close();}
