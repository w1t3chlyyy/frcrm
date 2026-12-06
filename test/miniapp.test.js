const {test, afterEach} = require('node:test');
const assert = require('node:assert/strict');
process.env.TELEGRAM_BOT_TOKEN='test-token';
const auth = require('../lib/miniapp-auth'); const sb = require('../lib/supabase'); const bot = require('../api/bot');
const originals = {validate: auth.validateInitData, select: sb.select, update: sb.update, insert: sb.insert, getMember:bot.getMember};
auth.validateInitData=()=>({ok:true,user:{id:7}});
bot.getMember=async()=>({tg_id:7,role:'owner',is_active:true});
const handler=require('../api/miniapp');
afterEach(()=> {sb.select=originals.select;sb.update=originals.update;sb.insert=originals.insert;});
function response(){return {code:200,setHeader(){},status(n){this.code=n;return this},json(body){this.body=body;return this}}}
async function run(action,payload){const r=response();await handler({method:'POST',headers:{'x-init-data':'test'},body:{action,payload}},r);return r.body}
test('rejects negative expenses before inserting',async()=>{let wrote=false;sb.insert=async()=>{wrote=true};const r=await run('add_expense',{amount:-1});assert.equal(r.ok,false);assert.equal(wrote,false)});
test('completes only own task without report',async()=>{let patch;sb.select=async()=>[{id:8,assignee_tg:7,status:'open',needs_report:false}];sb.update=async(t,p)=>{patch=p;return [p]};const r=await run('complete_task',{task_id:8});assert.equal(r.ok,true);assert.equal(patch.status,'done')});
test('refuses completion of somebody else task',async()=>{let wrote=false;sb.select=async()=>[{id:8,assignee_tg:9,status:'open',needs_report:false}];sb.update=async()=>{wrote=true};const r=await run('complete_task',{task_id:8});assert.equal(r.ok,false);assert.equal(wrote,false)});
test('payout may only be marked once',async()=>{sb.update=async()=>[];const r=await run('mark_paid',{payout_id:3});assert.equal(r.ok,false);assert.match(r.error,/уже отмечена/)});
test('rejects fractional kopecks for expense and piggy out',async()=>{
 let wrote=false;sb.insert=async()=>{wrote=true};
 for(const action of ['add_expense','piggy_out']){const r=await run(action,{amount:1.001,title:'test'});assert.equal(r.ok,false);}
 assert.equal(wrote,false);
});
test('allows restoring an inactive team member',async()=>{
 let saved;sb.update=async(t,p,q)=>{saved={t,p,q};return [p]};
 const r=await run('update_member',{tg_id:9,is_active:true,share:20});
 assert.equal(r.ok,true);assert.deepEqual(saved.p,{share:20,is_active:true});
});
