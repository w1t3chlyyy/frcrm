// Cloudflare Cron Trigger. Add WORKER_URL as a variable and WORKER_SECRET as a secret.
// The service accepts no arbitrary URLs from users; it only claims prevalidated jobs.
export default {
  async scheduled(_event,env,ctx) {
    ctx.waitUntil((async()=>{
      if(!env.WORKER_URL || !env.WORKER_SECRET) throw new Error('scheduler not configured');
      const url=new URL(env.WORKER_URL);
      if(url.protocol!=='https:' || !url.hostname.endsWith('.up.railway.app') || url.username || url.password)throw new Error('invalid worker host');
      url.pathname='/tick';url.search='';url.hash='';
      const res=await fetch(url.toString(),{method:'POST',headers:{Authorization:`Bearer ${env.WORKER_SECRET}`},signal:AbortSignal.timeout(120000)});
      if(!res.ok)throw new Error(`worker status ${res.status}`);
    })());
  }
};
