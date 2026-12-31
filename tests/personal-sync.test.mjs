import test from 'node:test';
import assert from 'node:assert/strict';
import {synchronize,decide,open} from '../personal-sync-v1.mjs';
import {serializeShopping} from '../shopping-adapter.mjs';
const phrase='fictional long test password',approve=async()=>true;
const fixture=n=>({items:n?[{id:'test',name:'fixture'+n,store:'スーパー',done:false}]:[],favorites:[]});
function device(n){
 const mem=new Map();let raw=serializeShopping(fixture(n)),writes=0,backup=null;
 return {use(){globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v)}},
  adapter:{app:'shopping',capture:()=>({raw,source:raw,empty:!JSON.parse(raw).items.length}),validate:serializeShopping,receive(v,s){assert.equal(raw,s.raw);backup=raw;raw=v;writes++}},
  edit(n){raw=serializeShopping(fixture(n))},get raw(){return raw},get writes(){return writes},get backup(){return backup}};
}
function server(){let rows=[];return {rows,login:async()=> 'test-token',latest:async()=>rows.at(-1)??null,request:async(path,{body})=>{
  assert.equal(body.revision,rows.length+1);
  assert(!JSON.stringify(body).includes('fixture'));rows.push({revision:body.revision,envelope:body.envelope});return [];
 }}}
test('first device upload, second device receive, later update, conflict and wrong key',async()=>{
 const s=server(),a=device(1),b=device(0);
 a.use();await synchronize(a.adapter,{phrase,approve},s);assert.equal(s.rows.length,1);assert.equal(a.writes,0);
 b.use();await synchronize(b.adapter,{phrase,approve},s);assert.equal(b.raw,a.raw);assert.equal(b.writes,1);
 a.use();a.edit(2);await synchronize(a.adapter,{phrase,approve},s);assert.equal(s.rows.length,2);
 b.use();await synchronize(b.adapter,{phrase,approve},s);assert.equal(b.raw,a.raw);assert.match(b.backup,/fixture1/);
 a.use();a.edit(3);await synchronize(a.adapter,{phrase,approve},s);
 b.use();b.edit(4);const before=b.raw;
 await assert.rejects(synchronize(b.adapter,{phrase,approve},s),/異なる記録/);assert.equal(b.raw,before);assert.equal(s.rows.length,3);
 await assert.rejects(synchronize(b.adapter,{phrase:'a different password',approve},s));assert.equal(b.raw,before);
});
test('concurrent edit, cancel and unknown POST result never silently write',async()=>{
 const s=server(),a=device(1);a.use();
 assert.match(await synchronize(a.adapter,{phrase,approve:async()=>false},s),/キャンセル/);assert.equal(s.rows.length,0);
 await assert.rejects(synchronize(a.adapter,{phrase,approve:async()=>{a.edit(2);return true}},s),/変わりました/);
 assert.equal(s.rows.length,0);
 const post=s.request;s.request=async(...args)=>{await post(...args);throw Error('timeout')};
 await assert.rejects(synchronize(a.adapter,{phrase,approve},s),/再送せず/);assert.equal(s.rows.length,1);
 s.request=post;await synchronize(a.adapter,{phrase,approve},s);assert.equal(s.rows.length,1);
});
test('missing remote or stale revisions, empty sends, invalid record blocked',()=>{
 assert.equal(decide({local:'x',remote:null,checkpoint:{revision:2,hash:'b'},empty:false}),'conflict');
 assert.equal(decide({local:'x',remote:{revision:1,hash:'x'},checkpoint:{revision:2,hash:'x'},empty:false}),'conflict');
 assert.equal(decide({local:'empty',remote:{revision:1,hash:'old'},checkpoint:{revision:1,hash:'old'},empty:true}),'conflict');
 assert.throws(()=>serializeShopping({items:[{id:'x',name:''}],favorites:[]}));
 assert.throws(()=>serializeShopping({items:[{id:'x',name:'a',store:'スーパー',done:false,extra:1}],favorites:[]}));
});
