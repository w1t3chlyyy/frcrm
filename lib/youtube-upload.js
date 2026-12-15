'use strict';
// Low-level resumable upload protocol. The caller must securely store the
// session URL and persist it before sending any bytes. Not wired to UI yet.
const START = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet%2Cstatus';
const CHUNK = 8 * 1024 * 1024;
function sessionUrl(value) {
  let u; try { u = new URL(value); } catch { throw new Error('invalid_youtube_session'); }
  if (u.protocol !== 'https:' || u.hostname !== 'www.googleapis.com' || u.port || u.username || u.password || u.pathname !== '/upload/youtube/v3/videos' || u.searchParams.get('uploadType') !== 'resumable' || !u.searchParams.get('upload_id')) throw new Error('invalid_youtube_session');
  return u.href;
}
function checkedSize(size) { if (!Number.isSafeInteger(size) || size <= 0 || size > 256 * 1024 ** 3) throw new Error('invalid_video_size'); return size; }
function auth(token) { if (typeof token !== 'string' || !token || /[\r\n]/.test(token)) throw new Error('invalid_youtube_token'); return `Bearer ${token}`; }
function metadata(caption, privacy = 'private') {
  if (typeof caption !== 'string' || !caption.trim() || caption.length > 5000 || !['private','unlisted','public'].includes(privacy)) throw new Error('invalid_youtube_metadata');
  const description=caption.trim();
  const title=description.split(/\r?\n/).map(x=>x.trim()).find(Boolean).replace(/[<>]/g,'').slice(0,100).trim();
  if (!title) throw new Error('invalid_youtube_title');
  return {snippet:{title,description,categoryId:'22'},status:{privacyStatus:privacy,selfDeclaredMadeForKids:false}};
}
async function start({token,size,mime,caption,privacy='private',request=fetch}) {
  checkedSize(size);const authorization=auth(token);
  if(typeof mime!=='string' || !/^video\/[a-z0-9.+-]+$/i.test(mime)) throw new Error('invalid_video_mime');
  const res=await request(START,{method:'POST',redirect:'manual',headers:{Authorization:authorization,'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Length':String(size),'X-Upload-Content-Type':mime},body:JSON.stringify(metadata(caption,privacy)),signal:AbortSignal.timeout(30000)});
  if(!res.ok)throw Object.assign(new Error('youtube_session_failed'),{status:res.status});
  return sessionUrl(res.headers.get('location'));
}
async function status({url,token,size,request=fetch}) {
 checkedSize(size); const res=await request(sessionUrl(url),{method:'PUT',redirect:'manual',headers:{Authorization:auth(token),'Content-Range':`bytes */${size}`,'Content-Length':'0'},signal:AbortSignal.timeout(30000)});
 return parseResponse(res,size);
}
async function parseResponse(res,size) {
 if(res.status===308){
  const range=res.headers.get('range'); if(!range)return {complete:false,offset:0};
  const m=/^bytes=0-(\d+)$/.exec(range);if(!m)throw new Error('youtube_invalid_range');
  const offset=Number(m[1])+1;if(!Number.isSafeInteger(offset)||offset>size)throw new Error('youtube_invalid_range');
  return {complete:false,offset};
 }
 if(res.ok){const body=await res.json().catch(()=>({}));if(typeof body.id!=='string'||!/^[-_A-Za-z0-9]{1,100}$/.test(body.id))throw new Error('youtube_missing_id');return {complete:true,id:body.id};}
 throw Object.assign(new Error('youtube_upload_failed'),{status:res.status});
}
async function sendChunk({url,token,size,offset,bytes,mime,request=fetch}) {
 checkedSize(size);if(!Number.isSafeInteger(offset)||offset<0||offset>=size||!Buffer.isBuffer(bytes)||!bytes.length||offset+bytes.length>size||bytes.length>CHUNK||(offset+bytes.length<size&&bytes.length!==CHUNK))throw new Error('invalid_video_chunk');
 if(typeof mime!=='string'||!/^video\/[a-z0-9.+-]+$/i.test(mime))throw new Error('invalid_video_mime');
 const end=offset+bytes.length-1;
 // On failure caller MUST query status before any retry: the server may have
 // received the data despite a timeout. No redirect following with credentials.
 const res=await request(sessionUrl(url),{method:'PUT',redirect:'manual',headers:{Authorization:auth(token),'Content-Type':mime,'Content-Length':String(bytes.length),'Content-Range':`bytes ${offset}-${end}/${size}`},body:bytes,signal:AbortSignal.timeout(120000)});
 return parseResponse(res,size);
}
module.exports={CHUNK,sessionUrl,metadata,start,status,sendChunk};
