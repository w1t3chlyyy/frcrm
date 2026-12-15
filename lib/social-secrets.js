'use strict';
const crypto=require('node:crypto');
// Generate SOCIAL_TOKEN_ENCRYPTION_KEY independently; 32 random bytes in base64.
// Never log encrypted values, keys, decrypted tokens, or OAuth provider bodies.
function keyFromEnv(env=process.env) {
 const raw=String(env.SOCIAL_TOKEN_ENCRYPTION_KEY||'');
 if(!/^[A-Za-z0-9+/]{43}=$/.test(raw))throw new Error('Ключ шифрования соцсетей не настроен.');
 const key=Buffer.from(raw,'base64');if(key.length!==32 || key.toString('base64')!==raw)throw new Error('Неверный ключ шифрования соцсетей.');return key;
}
function aad(owner,platform){
 if(!Number.isSafeInteger(owner)||owner<=0||!['threads','instagram','youtube','vk','rutube'].includes(platform))throw new Error('Некорректная привязка соцсети.');
 return Buffer.from(`frcrm:social:v1:${owner}:${platform}`,'utf8');
}
function seal(value,{owner,platform},env=process.env){
 if(typeof value!=='string'||!value||Buffer.byteLength(value)>16384)throw new Error('Некорректный токен соцсети.');
 const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv('aes-256-gcm',keyFromEnv(env),iv);cipher.setAAD(aad(owner,platform));
 const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
 return ['v1',iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),encrypted.toString('base64url')].join('.');
}
function open(box,{owner,platform},env=process.env){
 const parts=String(box||'').split('.');if(parts.length!==4||parts[0]!=='v1'||parts.some(x=>!/^[A-Za-z0-9_-]+$/.test(x)))throw new Error('Некорректные данные соцсети.');
 try {const iv=Buffer.from(parts[1],'base64url'),tag=Buffer.from(parts[2],'base64url'),data=Buffer.from(parts[3],'base64url');if(iv.length!==12||tag.length!==16||data.length>16384)throw new Error('invalid');
  const cipher=crypto.createDecipheriv('aes-256-gcm',keyFromEnv(env),iv);cipher.setAAD(aad(owner,platform));cipher.setAuthTag(tag);return Buffer.concat([cipher.update(data),cipher.final()]).toString('utf8');
 } catch {throw new Error('Не удалось расшифровать подключение соцсети.');}
}
module.exports={seal,open};
