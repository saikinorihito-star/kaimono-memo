import test from 'node:test';
import assert from 'node:assert/strict';
import {beginRecovery,exchangeRecovery,recoveryPending,recoveryCodeFromFailedRedirect,changeRecoveredPassword,seal,open} from './personal-sync-v1.mjs';
const storage=()=>{const m=new Map;return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}};
test('PKCE recovery: verified challenge, expiry, single-use local verifier, password update',async()=>{
 const s=storage(),time=1000000,now=()=>time;let challenge;
 await beginRecovery('test@example.invalid',{storage:s,now,send:async(path,o)=>{
  assert.match(path,/^\/auth\/v1\/recover\?redirect_to=/);assert.equal(o.method,'POST');assert.equal(o.body.code_challenge_method,'s256');challenge=o.body.code_challenge;
 }});
 assert(recoveryPending(s,now));assert(!recoveryPending(s,()=>time+1200000));
 let count=0;
 await assert.rejects(exchangeRecovery('code',{storage:s,now:()=>time+1200000,send:async()=>{count++}}));assert.equal(count,0);
 const token=await exchangeRecovery('code',{storage:s,now,send:async(path,o)=>{
  assert.equal(path,'/auth/v1/token?grant_type=pkce');assert.equal(o.body.auth_code,'code');assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(o.body.code_verifier))).toString('base64url'),challenge);
  return {access_token:'mock-test-token-12345678901234567890'};
 }});
 assert(!recoveryPending(s,now));await assert.rejects(exchangeRecovery('code',{storage:s,now,send:async()=>{count++}}));assert.equal(count,0);
 await assert.rejects(changeRecoveredPassword(token,'short',{send:async()=>{count++}}));assert.equal(count,0);
 await changeRecoveredPassword(token,'mock-password-123',{send:async(path,o)=>{assert.equal(path,'/auth/v1/user');assert.equal(o.token,token);assert.equal(o.method,'PUT');assert.deepEqual(o.body,{password:'mock-password-123'});return {id:'mock-user'}}});
});
test('failed recovery request removes pending verifier',async()=>{
 const s=storage();await assert.rejects(beginRecovery('test@example.invalid',{storage:s,send:async()=>{throw Error('offline')}}));assert(!recoveryPending(s));
});
test('five Unicode characters permitted only for shopping, exact key preserved',async()=>{
 const data={items:[]},app='shopping',revision=1;
 for(const phrase of ['あいうえお','日本語合言','あ漢字😀語','old-phrase-123456789']){
  const e=await seal({app,revision,data},phrase);assert.deepEqual(await open(e,{app,revision},phrase),data);
 }
 await assert.rejects(seal({app,revision,data},'あいうえ'));
 await assert.rejects(seal({app:'asset',revision,data},'あいうえお'));
 const e=await seal({app,revision,data},'あいうえお');await assert.rejects(open(e,{app,revision},'あいうえか'));
});

test('failed localhost redirect accepts only a single PKCE code and still needs pending verifier',async()=>{
 const code='mock-1234-abcd';
 assert.equal(recoveryCodeFromFailedRedirect('http://localhost:3000/?code='+code),code);
 assert.equal(recoveryCodeFromFailedRedirect('http://127.0.0.1/?code='+code),code);
 for(const url of ['http://localhost','https://untrusted.invalid/?code='+code,'http://localhost/?code=a&code=b','http://localhost/?code=a#error=expired','http://localhost/#access_token=secret','http://localhost/?code=a&error=expired','http://user@localhost/?code=a','http://localhost/?code=%2F%26']){
  assert.throws(()=>recoveryCodeFromFailedRedirect(url));
 }
 let called=0;
 await assert.rejects(exchangeRecovery(code,{storage:storage(),send:async()=>{called++;}}));
 assert.equal(called,0);
});
test('rate-limited request preserves previous pending verification', async()=>{
 const s=storage(),old=globalThis.fetch;
 let first;
 await beginRecovery('test@example.invalid',{storage:s,send:async(_,o)=>{first=o.body.code_challenge}});
 try{
 globalThis.fetch=async()=>new Response(null,{status:429});
 await assert.rejects(beginRecovery('test@example.invalid',{storage:s}),/今回は送信されていません/);
 await exchangeRecovery('test',{storage:s,send:async(_,o)=>{
 assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(o.body.code_verifier))).toString('base64url'),first);
 return {access_token:'mock-test-only-1234567890'};
 }});
 }finally{globalThis.fetch=old}
});
test('invalid link displays safe error without URL',()=>{
 assert.throws(()=>recoveryCodeFromFailedRedirect('http://localhost:3000/#error=access_denied&error_code=otp_expired'),/無効または期限切れ/);
});
