'use strict';
const http=require('node:http');const crypto=require('node:crypto');

function authorized(actual, secret){
 if(typeof secret!=='string'||secret.length<32||typeof actual!=='string')return false;
 const a=Buffer.from(actual),b=Buffer.from(`Bearer ${secret}`);
 return a.length===b.length&&crypto.timingSafeEqual(a,b);
}

let inFlight=null;
async function runTick(){
  // Keep the health endpoint and old cron caller, but never claim jobs, open
  // browsers, or publish: social publishing is manual-only now.
  console.log(JSON.stringify({ok:true,status:'manual_only',autopilot:'disabled',browserLogin:'disabled'}));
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
   await runTick();
  }catch(error){
   console.error('social tick failed:',error?.message||'unknown_error');
  }finally{inFlight=null;}
 })();
});
const port=Number(process.env.PORT)||3000;server.listen(port,'0.0.0.0');
