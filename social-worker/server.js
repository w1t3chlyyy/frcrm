'use strict';
const http=require('node:http');const crypto=require('node:crypto');
const db=require('../lib/supabase');
const {processOne}=require('./executor');
const autopilot=require('./threads-autopilot');
const metaRefresh=require('./meta-refresh');
const browserLogin=require('./browser-login');

function authorized(actual, secret){
 if(typeof secret!=='string'||secret.length<32||typeof actual!=='string')return false;
 const a=Buffer.from(actual),b=Buffer.from(`Bearer ${secret}`);
 return a.length===b.length&&crypto.timingSafeEqual(a,b);
}

const server=http.createServer(async(req,res)=>{
 res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
 if(req.method==='GET'&&req.url==='/health'){res.statusCode=200;return res.end('{"ok":true}');}
 if(req.method!=='POST'||req.url!=='/tick'){res.statusCode=404;return res.end('{"ok":false}');}
 if(!authorized(req.headers.authorization,process.env.SOCIAL_WORKER_SECRET)){res.statusCode=401;return res.end('{"ok":false}');}
 try{
  await db.rpc('crm_social_mark_uncertain',{p_before:new Date(Date.now()-15*60*1000).toISOString()});
  await metaRefresh.refreshDue().catch(()=>{});
  const login=await browserLogin.tick().catch(err=>({status:'login_error'}));
  const auto=await autopilot.tick();
  const result=await processOne();
  res.statusCode=200;
  return res.end(JSON.stringify({ok:true,status:result.status,autopilot:auto.status,browserLogin:login.status}));
 }catch{res.statusCode=503;return res.end('{"ok":false}');}
});
const port=Number(process.env.PORT)||3000;server.listen(port,'0.0.0.0');
