import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {startSession} from './adapter.mjs';
const html=readFileSync('index.html','utf8');
const part=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
const sample=name=>JSON.stringify({items:name?[{id:'1',name,store:'その他',done:false}]:[],favorites:[]});
const keygen=()=>crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
async function setup(){
 let data=null, writes=0;
 const relay={async get(){return structuredClone(data)},async append(c,r,p){
  if(r!==(data?.rev??0))return false;data=structuredClone(p);writes++;return true;
 }};
 const key=await keygen();
 function client(seed=false){
  const history=[],events=new EventTarget(),store=new Map(),KEY='kaimono-memo-v1';
  const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)};
  const app=vm.runInNewContext(`
  ${part('const KEY=','function showPrevious')}
  function showPrevious(){}function clearUndo(){}function render(){}
  ${part('function writeList','try{const raw=localStorage')}
  const BACKUP_TYPE='kaimono-memo-backup';let lastPersisted;
  ${part('function checkBackup','const moveStatus=')}
  ${part('function applyLocal',"$('previous').onclick")}
  verifiedRaw=null;
  ({storage:localStorage,check:checkBackup,apply:applyLocal,read(){requireCurrentList();return verifiedRaw}})
  `,{localStorage:storage});
  const edit=n=>app.apply(JSON.parse(sample(n)));edit('牛乳');
  const start=(k=key)=>startSession({channel:'test',key:k,relay,seed,notify:x=>history.push(x)},app,events);
  const session=start();
  return {app,events,start,session,edit,store,KEY,result:()=>history.at(-1),async sync(){await session.refresh();return history.at(-1)}};
 }
 const a=client(true);await a.session.ready;assert.equal(a.result(),'sent');
 const b=client();await b.session.ready;assert.equal(b.result(),'same');
 return {a,b,relay,client,get packet(){return data},get writes(){return writes}};
}
test('both directions, previous snapshot, no plaintext, repeated focus',async()=>{
 const t=await setup(),{a,b}=t;
 a.edit('パン');a.events.dispatchEvent(new Event('shopping-saved'));
 await new Promise(r=>setTimeout(r,30));
 assert.equal(await b.sync(),'received');assert.equal(b.app.read(),sample('パン'));
 assert.equal(JSON.parse(b.store.get(b.KEY+'-previous-v1')).raw,sample('牛乳'));
 b.edit('豆腐');assert.equal(await b.sync(),'sent');assert.equal(await a.sync(),'received');
 assert.equal(a.app.read(),sample('豆腐'));assert.equal(await a.sync(),'same');
 assert.equal(t.writes,3);assert(!JSON.stringify(t.packet).includes('豆腐'));
});
test('conflicting edits',async()=>{
 const {a,b}=await setup();a.edit('A');b.edit('B');await a.sync();
 assert.equal(await b.sync(),'conflict');assert.equal(b.app.read(),sample('B'));
});
test('lost response survives restart without duplicate upload',async()=>{
 const t=await setup(),{a,relay}=t;
 relay.append=async()=>{throw Error()};a.edit('A');assert.equal(await a.sync(),'unconfirmed');
 a.session.stop();await a.start().ready;assert.equal(a.result(),'review');assert.equal(t.writes,1);
});
test('accepted write, missing readback, independent reconciliation',async()=>{
 const t=await setup(),{a,relay}=t,read=relay.get;let i=0;
 relay.get=()=>++i===2?null:read();a.edit('A');assert.equal(await a.sync(),'unconfirmed');
 assert.equal(await a.sync(),'same');assert.equal(t.writes,2);
});
test('empty list and unavailable server',async()=>{
 const {a,relay}=await setup();a.edit('');assert.equal(await a.sync(),'review');
 relay.get=()=>null;assert.equal(await a.sync(),'missing');
});
test('wrong key or modified packet',async()=>{
 const t=await setup(),{a}=t;a.session.stop();await a.start(await keygen()).ready;
 assert.equal(a.result(),'blocked');t.packet.body='AAAA';await a.start().ready;
 assert.equal(a.result(),'blocked');assert.equal(a.app.read(),sample('牛乳'));
});
test('older revision rejected',async()=>{
 const t=await setup(),old=t.packet;t.a.edit('X');await t.a.sync();t.relay.get=()=>old;
 assert.equal(await t.a.sync(),'rollback');
});
test('full backup storage',async()=>{
 const {a,b}=await setup();a.edit('A');await a.sync();b.app.storage.setItem=()=>{throw Error()};
 assert.equal(await b.sync(),'blocked');assert.equal(b.app.read(),sample('牛乳'));
});
test('local edit during read',async()=>{
 const {a,b,relay}=await setup();a.edit('A');await a.sync();const get=relay.get;
 relay.get=()=>{b.edit('B');return get()};assert.equal(await b.sync(),'changed');assert.equal(b.app.read(),sample('B'));
});
test('concurrent append accepts only one and keeps both local edits',async()=>{
 const t=await setup(),{a,b}=t;a.edit('A');b.edit('B');
 const results=await Promise.all([a.sync(),b.sync()]);
 assert.equal(t.writes,2);assert.equal(results.filter(s=>s==='sent').length,1);
 assert.equal(a.app.read(),sample('A'));assert.equal(b.app.read(),sample('B'));
});
test('stop during read prevents apply',async()=>{
 const {a,b,relay}=await setup();a.edit('A');await a.sync();
 const read=relay.get;relay.get=()=>{b.session.stop();return read()};
 await b.sync();assert.equal(b.app.read(),sample('牛乳'));
});
test('new profile with different data requires review',async()=>{
 const {a,client}=await setup();a.edit('A');await a.sync();
 const c=client();await c.session.ready;assert.equal(c.result(),'review');assert.equal(c.app.read(),sample('牛乳'));
});
test('invalid items prevent transmission',async()=>{
 const t=await setup();t.a.edit(' ');assert.equal(await t.a.sync(),'blocked');assert.equal(t.writes,1);
});
