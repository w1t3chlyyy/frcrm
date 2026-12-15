'use strict';
const oauth=require('../lib/youtube-oauth');
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Type','text/plain; charset=utf-8');
 if(req.method!=='GET')return res.status(405).send('Метод не поддерживается.');
 if(process.env.SOCIAL_FEATURE_PREVIEW!=='true')return res.status(404).send('Подключение пока недоступно.');
 if(req.query?.error)return res.status(400).send('Подключение YouTube отменено. Вернитесь в CRM.');
 try{await oauth.finish(req.query?.state,req.query?.code);return res.status(200).send('YouTube подключён. Вернитесь в CRM.');}
 catch{return res.status(400).send('Не удалось подключить YouTube. Вернитесь в CRM и попробуйте снова.');}
};
