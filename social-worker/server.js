'use strict';
const http=require('node:http');const crypto=require('node:crypto');
const db=require('../lib/supabase');
const {processOne}=require('./executor');
const metaRefresh=require('./meta-refresh');
const browserLogin=require('./browser-login');

function authorized(actual, secret){
 if(typeof secret!=='string'||secret.length<32||typeof actual!=='string')return false;
 const a=Buffer.from(actual),b=Buffer.from(`Bearer ${secret}`);
 return a.length===b.length&&crypto.timingSafeEqual(a,b);
}

let inFlight=null;
async function runTick(){
  await db.rpc('crm_social_mark_uncertain',{p_before:new Date(Date.now()-15*60*1000).toISOString()});
  const login=await browserLogin.tick().catch(err=>({status:'login_error'}));
  const result=await processOne();
  // Unapproved replies stay paused until the browser-based review flow exists.
  console.log(JSON.stringify({ok:true,status:result.status,errorCode:result.errorCode||null,autopilot:'approval_required',browserLogin:login.status}));
}

const server=http.createServer(async(req,res)=>{
 res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
 if(req.method==='GET'&&req.url==='/health'){res.statusCode=200;return res.end('{"ok":true}');}
 if(req.method!=='POST'||req.url!=='/tick'){res.statusCode=404;return res.end('{"ok":false}');}
 if(!authorized(req.headers.authorization,process.env.SOCIAL_WORKER_SECRET)){res.statusCode=401;return res.end('{"ok":false}');}
 if(inFlight){res.statusCode=202;return res.end('{"ok":true,"status":"busy"}');}
 res.statusCode=202;
 res.end('{"ok":true,"status":"started"}');
 inFlight=(async()=>{
  try{
   await metaRefresh.refreshDue().catch(()=>{});
   await runTick();
  }catch(error){
   console.error('social tick failed:',error?.message||'unknown_error');
  }finally{inFlight=null;}
 })();
});
const port=Number(process.env.PORT)||3000;server.listen(port,'0.0.0.0');