import {existsSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=dirname(fileURLToPath(import.meta.url));
if(existsSync(join(root,'.env')))process.loadEnvFile(join(root,'.env'));
export async function configuration(overrides={}){
 const env=process.env,dataDir=overrides.dataDir??env.LIBFLOW_DATA??join(root,'data');
 const config={dataDir,databaseUrl:env.DATABASE_URL,databasePath:join(dataDir,'postgres'),legacyPath:join(dataDir,'libflow.sqlite'),host:env.HOST??'127.0.0.1',port:Number(env.PORT??3000),origin:env.APP_ORIGIN??`http://127.0.0.1:${env.PORT??3000}`,mailMode:env.MAIL_MODE??'file',smtpUrl:env.SMTP_URL,mailFrom:env.MAIL_FROM,googleClientId:env.GOOGLE_CLIENT_ID,googleClientSecret:env.GOOGLE_CLIENT_SECRET,production:env.NODE_ENV==='production',backupDirectory:env.BACKUP_DIR??join(dataDir,'backups'),...overrides};
 const origin=new URL(config.origin);
 config.trustProxy=overrides.trustProxy??env.TRUST_PROXY==='1';
 if(origin.pathname!=='/'||origin.username||origin.password||origin.search||origin.hash)throw new Error('APP_ORIGIN must contain only scheme, hostname and port.');
 config.origin=origin.origin;
 if(config.production&&(!config.databaseUrl||origin.protocol!=='https:'||config.mailMode!=='smtp'||!config.smtpUrl||!env.MAIL_ENCRYPTION_KEY))throw new Error('Production requires DATABASE_URL, HTTPS APP_ORIGIN, SMTP_URL, MAIL_MODE=smtp and MAIL_ENCRYPTION_KEY.');
 if(config.mailMode==='file'&&(!['127.0.0.1','localhost'].includes(origin.hostname)||config.host!=='127.0.0.1'))throw new Error('File mail is only allowed on loopback. Configure SMTP for external access.');
 if(!['file','smtp'].includes(config.mailMode))throw new Error('MAIL_MODE must be file or smtp.');
 if(!Number.isInteger(config.port)||config.port<1||config.port>65535)throw new Error('Invalid PORT.');
 if(overrides.key)config.key=overrides.key;
 else if(env.MAIL_ENCRYPTION_KEY)config.key=Buffer.from(env.MAIL_ENCRYPTION_KEY,'base64');
 else{
  await mkdir(dataDir,{recursive:true});const path=join(dataDir,'.mail-key');
  try{config.key=await readFile(path);}catch(e){if(e.code!=='ENOENT')throw e;config.key=randomBytes(32);await writeFile(path,config.key,{flag:'wx',mode:0o600});}
 }
 if(config.key.length!==32)throw new Error('MAIL_ENCRYPTION_KEY must be 32 random bytes encoded as base64.');
 return config;
}
