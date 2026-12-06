const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const sb = require('../lib/supabase');
const finance = require('../lib/finance');
const auth = require('../lib/miniapp-auth');
const telegram = require('../lib/telegram');
const original = { rpc: sb.rpc, fetch: global.fetch };
afterEach(() => { sb.rpc = original.rpc; global.fetch = original.fetch; });
function signed(date) {
  const p = new URLSearchParams({auth_date: String(date), user: JSON.stringify({id:42})});
  const data = [...p.entries()].sort(([a],[b]) => a < b ? -1 : 1).map(([k,v])=>`${k}=${v}`).join('\n');
  const key = crypto.createHmac('sha256','WebAppData').update(process.env.TELEGRAM_BOT_TOKEN).digest();
  p.set('hash', crypto.createHmac('sha256',key).update(data).digest('hex')); return p.toString();
}
test('Telegram signature, tampering, expiry and future dates', () => {
  process.env.TELEGRAM_BOT_TOKEN='test-token'; const now=Math.floor(Date.now()/1000);
  assert.equal(auth.validateInitData(signed(now)).ok,true);
  assert.equal(auth.validateInitData(signed(now-90000)).ok,false);
  assert.equal(auth.validateInitData(signed(now+3600)).ok,false);
  assert.equal(auth.validateInitData(signed(now).replace('%2242%22','%2243%22') + 'x').ok,false);
});
test('sale allocates every kopeck and uses a single RPC', async () => {
  let calls=0; sb.rpc=async (name,args) => { calls++; assert.equal(name,'crm_record_sale'); assert.equal(args.p_profits.reduce((n,p)=>n+Math.round(p.amount*100),0),100); return {id:1,...args}; };
  const members=[{tg_id:1,name:'a',share:33.33},{tg_id:2,name:'b',share:33.33},{tg_id:3,name:'c',share:33.34}];
  const r=await finance.recordSale({plan:{id:1,name:'Test',price:2,piggy_amount:1},buyer:'B',members,source:'bot'});
  assert.equal(calls,1); assert.equal(r.profits.length,3);
});
test('sale rejects invalid shares and amounts before writes', async () => {
  let calls=0; sb.rpc=async()=>{calls++};
  await assert.rejects(finance.recordSale({plan:{price:100,piggy_amount:1},members:[{share:50}]}),/100%/);
  await assert.rejects(finance.recordSale({plan:{price:100,piggy_amount:101},members:[{share:100}]}),/Некорректная/);
  assert.equal(calls,0);
});
test('sale message escapes user-provided HTML', () => {
  assert.match(finance.saleMessage({plan_name:'<x>',amount:1,buyer_name:'A & B'},[],0,{tg_id:1}),/&lt;x&gt;/);
});
test('animation forwards keyboard, including fallback', async () => {
  // Reload because the Telegram token is captured at module load.
  process.env.TELEGRAM_BOT_TOKEN='test-token'; delete require.cache[require.resolve('../lib/telegram')];
  const tg=require('../lib/telegram'); let payloads=[];
  global.fetch=async (url,opts) => {payloads.push(JSON.parse(opts.body)); return {json:async()=>payloads.length===1?{ok:false}:{ok:true,result:{}}};};
  const keyboard={keyboard:[[{text:'CRM'}]]}; await tg.sendAnimation(1,'url','caption',{reply_markup:keyboard});
  assert.deepEqual(payloads[0].reply_markup,keyboard); assert.deepEqual(payloads[1].reply_markup,keyboard);
});
test('weekly cutoff is 20:00 Moscow with no gap between periods', () => {
 const {weeklyPeriod}=require('../lib/weekly-period');
 const x=weeklyPeriod(new Date('2026-12-06T17:00:05Z'));
 assert.equal(x.fromIso,'2026-11-29T17:00:00.000Z'); assert.equal(x.toIso,'2026-12-06T17:00:00.000Z');
 assert.equal(x.periodStart,'2026-11-30'); assert.equal(x.periodEnd,'2026-12-06');
 assert.equal(weeklyPeriod(new Date('2026-12-13T17:01:00Z')).fromIso,x.toIso);
 assert.throws(()=>weeklyPeriod(new Date('2026-12-06T16:59:59Z')));
});
test('accrual uses kopecks and exclusive cutoff', async () => {
 const originalSelectAll=sb.selectAll;
 sb.selectAll=async(table)=>table==='sales' ? [
  {created_at:'2026-12-06T16:59:59Z',member_profits:[{tg_id:7,amount:0.1}]},
  {created_at:'2026-12-06T16:00:00Z',member_profits:[{tg_id:7,amount:0.2}]},
  {created_at:'2026-12-06T17:00:00Z',member_profits:[{tg_id:7,amount:500}]},
 ] : [{created_at:'2026-12-06T16:00:00Z',amount:0.1}];
 try { assert.deepEqual(await finance.memberAccrual(7,'2026-11-29T17:00:00Z','2026-12-06T17:00:00Z'),{earned:0.3,spent:0.1,total:0.2,sales:2}); } finally {sb.selectAll=originalSelectAll;}
});
test('money requires positive amounts with kopeck precision', () => {
 for(const n of [0,-1,0.001,'',null,Infinity,true]) assert.equal(finance.validMoney(n,false),false);
 for(const n of [0.01,1.23,3150]) assert.equal(finance.validMoney(n,false),true);
 assert.equal(finance.validMoney(0,true),true);
});
