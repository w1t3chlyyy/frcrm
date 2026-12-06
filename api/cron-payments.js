// Daily safety net. Faster retries can call /api/hooks/sale from the frccd hourly cron.
const sync=require('../lib/payment-sync');
module.exports=async(req,res)=>{
  const secret=process.env.CRON_SECRET;
  if(!secret || req.headers.authorization!==`Bearer ${secret}`) return res.status(401).json({ok:false});
  try{return res.status(200).json({ok:true,...await sync.drain()});}
  catch(e){console.error('payment retry:',String(e.message).slice(0,200));return res.status(500).json({ok:false,error:'sync_failed'});}
};
