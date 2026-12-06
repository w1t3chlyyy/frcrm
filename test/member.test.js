const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.TELEGRAM_BOT_TOKEN='test';
const auth=require('../lib/miniapp-auth'); const bot=require('../api/bot'); const sb=require('../lib/supabase'); const finance=require('../lib/finance'); const sync=require('../lib/plans-sync');
let member={tg_id:7,name:'Мария Иванова',role:'member',is_active:true,bank_details:'private'}; let writes=0;
auth.validateInitData=()=>({ok:true,user:{id:7}}); bot.getMember=async()=>member;
sb.select=async(table,query)=>table==='sales'?[{id:1,plan_name:'Start',buyer_name:'A',amount:990,created_at:'2026-12-01T00:00:00Z',member_profits:[{tg_id:1,amount:400}]}]:[];
sb.selectAll=async(table)=>table==='sales'?[{id:1,plan_name:'Start',buyer_name:'A',amount:990,created_at:'2026-12-01T00:00:00Z',member_profits:[{tg_id:1,amount:400}]}]:[];
sb.insert=async()=>{writes++;return []};sb.update=async()=>{writes++;return []};
finance.memberAccrual=async()=>({earned:0,spent:0,total:0,sales:0});finance.piggyBalance=async()=>0;finance.bankBalance=async()=>0;sync.syncPlans=async()=>{};
const handler=require('../api/miniapp');
function response(){return {code:200,setHeader(){},status(n){this.code=n;return this},json(body){this.body=body;return this}}}
async function run(action,payload={}){const r=response();await handler({method:'POST',headers:{'x-init-data':'test'},body:{action,payload}},r);return r.body}
test('member state hides owner-only data and other peoples share allocations',async()=>{
 const r=await run('state'); assert.equal(r.ok,true); assert.equal(r.me.name,'Мария Иванова');
 for(const field of ['members','tasksAll','pendingPayouts','invites']) assert.equal(r[field],undefined,field);
 assert.equal(r.recentSales[0].member_profits,undefined);assert.equal(r.monthSales[0].member_profits,undefined);
});
test('member cannot use any owner action, even via crafted API request',async()=>{
 for(const action of ['record_sale','add_expense','piggy_out','create_task','accept_task','update_member','update_plan','set_plans_source','create_invite','toggle_invite','mark_paid']) {
  const r=await run(action); assert.equal(r.ok,false,action); assert.match(r.error,/Только для владельца/,action);
 }
 assert.equal(writes,0);
});
test('inactive participant cannot use API',async()=>{member={...member,is_active:false};const r=await run('state'); assert.equal(r.needs_registration,true);assert.equal(writes,0)});
