'use strict';
const manual=require('../lib/social-manual');
module.exports=async(req,res)=>{const secret=process.env.CRON_SECRET;const auth=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');if(!secret)return res.status(503).json({ok:false,error:'CRON_SECRET не настроен'});if(auth!==secret)return res.status(401).json({ok:false});try{return res.status(200).json({ok:true,...await manual.runVideoReminders()});}catch(error){console.error('cron-social-reminders:',error.message);return res.status(500).json({ok:false,error:error.message});}};
