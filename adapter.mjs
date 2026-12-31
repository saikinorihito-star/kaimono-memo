import {connect} from './device-sync.mjs';
export function startSession({channel,key,relay,notify,seed=false},app,events){
 const prefix='kaimono-device-sync-v1:'+channel;
 const read=k=>app.storage.getItem(prefix+k);
 function set(k,value){
  const raw=JSON.stringify(value);
  if(read(k)===raw)return;
  app.storage.setItem(prefix+k,raw);
  if(read(k)!==raw)throw Error('storage');
 }
 function validate(raw){
  const data=JSON.parse(raw);
  const safe=app.check({app:'kaimono-memo-backup',version:1,items:data.items,favorites:data.favorites});
  if(JSON.stringify(safe)!==raw)throw Error('schema');
  return raw;
 }
 const local={seed,acceptFirst:app.acceptFirst,read:app.read,apply:raw=>app.apply(JSON.parse(raw)),
  pending:()=>read(':pending')!==null&&read(':pending')!=='false',
  setPending:v=>set(':pending',v),
  base(){
   const raw=read(':base');if(raw===null)return null;
   const b=JSON.parse(raw);
   if(!Number.isSafeInteger(b.rev)||b.rev<1||typeof b.hash!=='string'||b.hash.length!==44)throw Error('state');
   return b;
  },mark:b=>set(':base',b)};
 const session=connect({key,channel,relay,notify,local,validate});
 const onChange=()=>session.refresh();
 const names=['pageshow','online','focus','shopping-saved'];
 for(const name of names)events.addEventListener(name,onChange);
 const ready=session.refresh();
 return {ready,refresh:session.refresh,stop(){
  session.stop();for(const name of names)events.removeEventListener(name,onChange)
 }};
}
