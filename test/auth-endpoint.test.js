const {test}=require('node:test');const assert=require('node:assert/strict');const crypto=require('node:crypto');
process.env.TELEGRAM_BOT_TOKEN='test-token';
const bot=require('../api/bot'),sb=require('../lib/supabase');let saved=[];
bot.getMember=async(id)=>({tg_id:id,name:'Мария',role:'member',is_active:true});
sb.update=async(table,patch,where)=>{saved.push({table,patch,where});return [patch]};
const handler=require('../api/miniapp');
function signed(date){const p=new URLSearchParams({query_id:'AAEXAMPLE',user:JSON.stringify({id:7,first_name:'Мария'}),auth_date:String(date),signature:'third-party-signature'});const d=[...p.entries()].sort(([a],[b])=>a<b?-1:1).map(([k,v])=>`${k}=${v}`).join('\n');const key=crypto.createHmac('sha256','WebAppData').update(process.env.TELEGRAM_BOT_TOKEN).digest();p.set('hash',crypto.createHmac('sha256',key).update(d).digest('hex'));return p.toString()}
function response(){return {code:200,setHeader(){},status(n){this.code=n;return this},json(body){this.body=body;return this}}}
async function run(initData){const r=response();await handler({method:'POST',headers:{'x-init-data':initData},body:{action:'set_details',payload:{bank_details:'test'}}},r);return r}
test('properly signed inline launch reaches the correct member',async()=>{saved=[];const r=await run(signed(Math.floor(Date.now()/1000)));assert.equal(r.body.ok,true);assert.equal(saved[0].where.tg_id,'eq.7')});
test('missing, expired and altered initData never write',async()=>{saved=[];let r=await run('');assert.equal(r.code,401);assert.equal(r.body.code,'INIT_DATA_MISSING');r=await run(signed(Math.floor(Date.now()/1000)-90000));assert.equal(r.body.code,'INIT_DATA_EXPIRED');r=await run(signed(Math.floor(Date.now()/1000)).replace('%22id%22%3A7','%22id%22%3A8'));assert.equal(r.body.code,'INIT_DATA_INVALID');assert.equal(saved.length,0)});
test('missing server token produces diagnostic without authorizing',async()=>{delete process.env.TELEGRAM_BOT_TOKEN;try{const r=await run('x');assert.equal(r.code,503);assert.equal(r.body.code,'CONFIG_ERROR')}finally{process.env.TELEGRAM_BOT_TOKEN='test-token'}});
