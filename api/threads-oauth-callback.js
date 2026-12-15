'use strict';
const oauth=require('../lib/threads-oauth');
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Type','text/plain; charset=utf-8');
 if(req.method!=='GET')return res.status(405).send('Метод не поддерживается.');
 if(req.query?.error)return res.status(400).send('Подключение Threads отменено. Вернитесь в CRM.');
 try {await oauth.finish(req.query?.state,req.query?.code);return res.status(200).send('Threads подключён. Вернитесь в CRM.');}
 catch {return res.status(400).send('Не удалось подключить Threads. Вернитесь в CRM и попробуйте снова.');}
};
