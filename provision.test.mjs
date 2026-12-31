import {test} from 'node:test';
import assert from 'node:assert/strict';
import {issue,credentials,invite} from './provision.mjs';
import {startSession} from './adapter.mjs';
import {createHash} from 'node:crypto';
const pair=()=>crypto.subtle.generateKey({name:'RSA-OAEP',hash:'SHA-256',modulusLength:3072,publicExponent:new Uint8Array([1,0,1])},false,['wrapKey','unwrapKey']);
test('device approval, encrypted invitation, initial receive, local edits, restart and pause',async()=>{
 const [a,b,c]=await Promise.all([pair(),pair(),pair()]);
 const rec=await issue(a.publicKey),one=await credentials(rec,a);
 const card=await invite(rec,a,b.publicKey);
 await assert.rejects(credentials(card,c));
 const two=await credentials(card,b);
 assert.equal(one.channel,two.channel);assert.equal(two.key.extractable,false);
 let current=null,approved=false,calls=0;
 global.fetch=async(url,opts)=>{
  calls++;assert(url.endsWith('/rest/v1/rpc/kaimono_exchange_v1'));assert(!opts.body.includes('牛乳'));assert(!opts.body.includes('豆腐'));
  const {ticket,expected,nonce,payload}=JSON.parse(opts.body);
  assert(createHash('sha256').update(ticket).digest('hex').slice(0,32)===one.channel);
  let value='denied';
  if(approved){
   if(expected===null)value=current||'empty';
   else if((current?.rev||0)===expected){current={rev:expected+1,iv:nonce,body:payload};value='stored'}
   else value='conflict';
  }
  return {ok:true,json:async()=>value};
 };
 function profile(cred,seed){
  let raw=JSON.stringify({items:seed?[{id:'1',name:'牛乳'}]:[],favorites:[]}),ok=false,result;
  const mem=new Map(),events=new EventTarget();
  const app={storage:{getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v)},read:()=>raw,apply:d=>raw=JSON.stringify(d),check:({items,favorites})=>({items,favorites}),acceptFirst:()=>ok};
  const start=()=>startSession({...cred,seed,notify:v=>result=v},app,events);
  return {start,get result(){return result},accept(){ok=true},read:app.read,edit(){raw=raw.replace('牛乳','豆腐');events.dispatchEvent(new Event('shopping-saved'))}};
 }
 const x=profile(one,true),y=profile(two,false);
 const s=x.start();await s.ready;assert.equal(x.result,'denied');approved=true;await s.refresh();assert.equal(x.result,'sent');
 const r=y.start();await r.ready;assert.equal(y.result,'review');assert(!y.read().includes('牛乳'));
 y.accept();await r.refresh();assert.equal(y.result,'received');assert.equal(x.read(),y.read());
 y.edit();for(let i=0;i<100&&y.result!=='sent';i++)await new Promise(ok=>setTimeout(ok,10));
 assert.equal(y.result,'sent');s.stop();await x.start().ready;assert.equal(x.read(),y.read());r.stop();
 const n=calls;y.edit();assert.equal(calls,n);
});
