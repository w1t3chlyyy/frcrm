// Только сигнал о событии из общей базы; суммы и реквизиты берём из БД, не из HTTP.
const crypto=require('node:crypto');
const sync=require('../../lib/payment-sync');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function equal(a,b){const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return x.length>0 && x.length===y.length && crypto.timingSafeEqual(x,y)}
module.exports=async(req,res)=>{
  if(req.method!=='POST') return res.status(405).json({ok:false});
  if(!equal(req.headers['x-hook-secret'],process.env.FRCCD_HOOK_SECRET)) return res.status(401).json({ok:false});
  try {
    const body=typeof req.body==='string'?JSON.parse(req.body):req.body||{};
    if(body.drain===true) {const result=await sync.drain();return res.status(200).json({ok:true,...result});}
    if(!UUID.test(String(body.payment_id||''))) return res.status(400).json({ok:false,error:'payment_id required'});
    const result=await sync.processPayment(body.payment_id);
    if(result.status==='not_found') return res.status(404).json({ok:false,error:'event not found'});
    if(result.status!=='pending') await sync.deliverNotifications();
    return res.status(result.status==='pending'?202:200).json({ok:true,status:result.status});
  } catch(e) { console.error('payment hook:',String(e.message).slice(0,200));return res.status(500).json({ok:false,error:'sync_failed'}); }
};
