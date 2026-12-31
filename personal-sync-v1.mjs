/* Prototype only: no network, credentials, real records or browser writes.
   The caller validates each app's schema and re-reads state before applying. */
const APPS=new Set(['shopping','calendar','asset','racelab']);
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const rounds=600000,maxBytes=393200;
function assert(condition,message){if(!condition)throw new Error(message)}
function b64(bytes){let out='';for(let i=0;i<bytes.length;i+=8192)out+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(out)}
function unb64(s,max){assert(typeof s==='string'&&s.length<=Math.ceil(max/3)*4&&/^[A-Za-z0-9+/]*={0,2}$/.test(s),'Invalid encoding');const v=Uint8Array.from(atob(s),c=>c.charCodeAt(0));assert(v.length<=max,'Invalid size');return v}
function header(app,rev){assert(APPS.has(app)&&Number.isSafeInteger(rev)&&rev>=1,'Invalid metadata');return encoder.encode(JSON.stringify(['personal-app-sync',1,app,rev]));}
function validatePhrase(app,secret){
 const min=app==='shopping'?5:16;
 assert(typeof secret==='string'&&Array.from(secret).length>=min,'同期用の合言葉は'+min+'文字以上にしてください');
}
async function derive(secret,salt){
 assert(typeof secret==='string'&&Array.from(secret).length>=5,'同期用の合言葉は5文字以上にしてください');
 const raw=await crypto.subtle.importKey('raw',encoder.encode(secret),'PBKDF2',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:rounds},raw,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export async function seal({app,revision,data},secret){
 validatePhrase(app,secret);
 const aad=header(app,revision),bytes=encoder.encode(JSON.stringify(data));
 assert(bytes.length<=maxBytes,'Payload too large');
 const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
 const key=await derive(secret,salt);
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,bytes);
 return {v:1,app,revision,salt:b64(salt),iv:b64(iv),cipher:b64(new Uint8Array(cipher))};
}
export async function open(envelope,{app,revision},secret){
 validatePhrase(app,secret);
 assert(envelope?.v===1&&envelope.app===app&&envelope.revision===revision,'Wrong app or revision');
 const salt=unb64(envelope.salt,16),iv=unb64(envelope.iv,12);
 assert(salt.length===16&&iv.length===12,'Invalid parameters');
 const data=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:header(app,revision)},await derive(secret,salt),unb64(envelope.cipher,maxBytes+16));
 return JSON.parse(decoder.decode(data));
}
// Plan only after successful authentication and application-specific schema validation.
// local/remote/baseline are exact byte strings; null means absent, NOT an empty valid record.
export function plan(local,remote,baseline){
 if(local===remote)return 'same';
 if(baseline===null||local===null||remote===null)return 'review';
 if(local===baseline)return 'review_receive'; // user confirmation + verified backup
 if(remote===baseline)return 'send_if_revision_current';
 return 'conflict';
}

/* Only this existing project is contacted. The key below is a public client identifier. */
const endpoint="https://kqkcmfmchrrapglabwwr.supabase.co",publicKey="sb_publishable_HHoS-1l2FSMJFh6-pXrLOA_UToQluHE";
const table='/rest/v1/personal_app_sync_v1';
async function request(path,{method='GET',body,token,prefer}={}){
 const allowed=path.startsWith(table+'?')||path===table||path==='/auth/v1/token?grant_type=password'||path==='/auth/v1/token?grant_type=pkce'||path==='/auth/v1/user'||path==='/auth/v1/recover?redirect_to='+encodeURIComponent(RECOVERY_URL);
 assert(allowed,'Invalid request');
 const headers={'apikey':publicKey,'Accept':'application/json'};
 if(token)headers.Authorization='Bearer '+token;
 if(body!==undefined)headers['Content-Type']='application/json';
 if(prefer)headers.Prefer=prefer;
 const res=await fetch(endpoint+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(15000)});
 if(res.status===429&&path.includes('/recover'))throw Error('メール送信の上限に達しました。今回は送信されていません。再送を止め、時間を置いてください。');
 if(!res.ok&&path.includes('/recover'))throw Error('再設定メールを送信できません。時間を置いて再度お試しください。');
 if(!res.ok&&path==='/auth/v1/user')throw Error('パスワードを更新できません。再設定リンクと新しいパスワードを確認してください。');
 if(!res.ok&&path.includes('grant_type=pkce'))throw Error('再設定リンクを確認できません。有効期限や同じブラウザかどうかを確認してください。');
 if(!res.ok)throw Error(path.startsWith('/auth')?'ログインできません。既存のRace Labの認証情報を確認してください。':'同期先への通信・認証・版の照合に失敗しました。再取得してください（'+res.status+'）。');
 if(path.includes('/recover'))return {};
 try{return await res.json();}catch{throw Error('同期先の応答を確認できません。');}
}
const login=async(email,password)=>{
 const auth=await request('/auth/v1/token?grant_type=password',{method:'POST',body:{email,password}});
 assert(typeof auth.access_token==='string'&&auth.access_token.length>20,'ログイン応答を確認できません');
 return auth.access_token;
};
const latest=async(token,app)=>{
 assert(APPS.has(app),'Invalid app');
 const rows=await request(table+'?app=eq.'+app+'&select=revision,envelope&order=revision.desc&limit=1',{token});
 assert(Array.isArray(rows)&&rows.length<=1,'同期先の応答形式が異なります');
 return rows[0]??null;
};
async function digest(value){
 const raw=await crypto.subtle.digest('SHA-256',encoder.encode(value));
 return Array.from(new Uint8Array(raw),x=>x.toString(16).padStart(2,'0')).join('');
}
export function decide({local,remote,checkpoint,empty}){
 if(!remote)return checkpoint?'conflict':empty?'review_empty':'first_send';
 if(checkpoint&&remote.revision<checkpoint.revision)return 'conflict';
 if(local===remote.hash)return 'same';
 if(!checkpoint)return empty?'first_receive':'conflict';
 if(remote.revision<checkpoint.revision)return 'conflict';
 if(local===checkpoint.hash&&remote.revision>checkpoint.revision)return 'receive';
 if(!empty&&remote.revision===checkpoint.revision&&remote.hash===checkpoint.hash)return 'send';
 return 'conflict';
}
const cpKey=app=>'personal-app-sync-checkpoint-v1-'+app;
function checkpoint(app){
 const raw=localStorage.getItem(cpKey(app));
 if(raw===null)return null;
 const value=JSON.parse(raw);
 assert(Number.isSafeInteger(value.revision)&&value.revision>0&&value.revision<=64&&/^[0-9a-f]{64}$/.test(value.hash),'同期履歴を確認できません');
 return value;
}
function remember(app,revision,hash){
 const value=JSON.stringify({revision,hash});
 localStorage.setItem(cpKey(app),value);
 assert(localStorage.getItem(cpKey(app))===value,'同期履歴を保存できません');
}
export async function synchronize(adapter,{email,password,phrase,approve,say=()=>{}},transport={login,latest,request}){
 assert(APPS.has(adapter.app),'Invalid app');
 const {app}=adapter;
 let snap=adapter.capture();
 const local=await digest(snap.raw),cp=checkpoint(app);
 validatePhrase(app,phrase);
 say('本人認証と保存先を確認中…');
 const token=await transport.login(email,password);
 const row=await transport.latest(token,app);
 let remote=null;
 if(row){
  assert(Number.isInteger(row.revision)&&row.revision>=1&&row.revision<=64,'保存版の不一致');
  const data=await open(row.envelope,{app,revision:row.revision},phrase);
  const raw=adapter.validate(data);
  remote={revision:row.revision,raw,hash:await digest(raw)};
 }
 const action=decide({local,remote,checkpoint:cp,empty:snap.empty});
 const unchanged=()=>{const now=adapter.capture();assert(now.raw===snap.raw&&now.source===snap.source,'確認中に端末データが変わりました。再度同期してください。');};
 unchanged();
 if(action==='conflict')throw Error('両方に異なる記録があります。自動上書きを停止しました。各端末で控えを保存してください。');
 if(action==='review_empty')throw Error('両方とも記録が空です。保存・送信は行いません。');
 if(!await approve(action,remote?.revision??0))return 'キャンセルしました。データは変更していません。';
 unchanged();
 if(action==='same'){remember(app,remote.revision,local);return '同期先と一致しました。'}
 if(action==='receive'||action==='first_receive'){
  // Verify the latest remote version again before writing. The local adapter retains a verified backup.
  const current=await transport.latest(token,app);
  assert(JSON.stringify(current?.envelope)===JSON.stringify(row.envelope)&&current?.revision===row.revision,'別端末で同期版が変わりました。');
  unchanged();
  adapter.receive(remote.raw,snap,remote.revision);
  assert(adapter.capture().raw===remote.raw,'端末側の読み返しが一致しません。');
  remember(app,remote.revision,remote.hash);
  return '端末への取り込みと読み返しが完了しました。';
 }
 assert(action==='first_send'||action==='send','Invalid action');
 const revision=(remote?.revision??0)+1;
 assert(revision<=64,'保存版の上限です。同期を停止しました。');
 const envelope=await seal({app,revision,data:JSON.parse(snap.raw)},phrase);
 unchanged();
 try{await transport.request(table,{method:'POST',token,body:{app,revision,envelope},prefer:'missing=default,return=representation'});}
 catch{throw Error('保存成功を確認できません。再送せず、もう一度同期先を確認してください。');}
 const saved=await transport.latest(token,app);
 assert(saved?.revision===revision&&saved.envelope?.cipher===envelope.cipher&&saved.envelope?.salt===envelope.salt&&saved.envelope?.iv===envelope.iv,'同期先の読み返しに失敗しました。');
 const decoded=await open(saved.envelope,{app,revision},phrase);
 assert(adapter.validate(decoded)===snap.raw,'復号後の読み返しが一致しません。');
 remember(app,revision,local);
 return '暗号化保存と読み返しが完了しました。';
}

/* PKCE recovery: no credentials or token are saved in the app. A short-lived
   verifier is kept locally so the mail link can be opened in another Safari tab. */
const RECOVERY_URL='https://saikinorihito-star.github.io/kaimono-memo/';
const RECOVERY_KEY='kaimono-password-recovery-v1';
const ttl=20*60*1000;
const url64=b=>b64(new Uint8Array(b)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
export async function beginRecovery(email,{send=request,storage=localStorage,now=Date.now}={}){
 assert(typeof email==='string'&&email.includes('@')&&email.length<=254,'メールアドレスを確認してください。');
 const verifier=url64(crypto.getRandomValues(new Uint8Array(32)));
 const pending=JSON.stringify({verifier,until:now()+ttl});
 const challenge=url64(await crypto.subtle.digest('SHA-256',encoder.encode(verifier)));
 const previous=recoveryPending(storage,now)?storage.getItem(RECOVERY_KEY):null;
 storage.setItem(RECOVERY_KEY,pending);
 assert(storage.getItem(RECOVERY_KEY)===pending,'再設定用の情報を端末に保存できません。');
 try{await send('/auth/v1/recover?redirect_to='+encodeURIComponent(RECOVERY_URL),{method:'POST',body:{email,code_challenge:challenge,code_challenge_method:'s256'}});}
 catch(e){if(storage.getItem(RECOVERY_KEY)===pending){if(previous)storage.setItem(RECOVERY_KEY,previous);else storage.removeItem(RECOVERY_KEY);}throw e;}
}
export function recoveryPending(storage=localStorage,now=Date.now){
 try{const p=JSON.parse(storage.getItem(RECOVERY_KEY));return !!p&&typeof p.verifier==='string'&&/^[A-Za-z0-9_-]{43}$/.test(p.verifier)&&Number.isFinite(p.until)&&now()<p.until&&p.until<=now()+ttl;}
 catch{return false;}
}

 // Extract only a PKCE authorization code from a failed local redirect.
 // The supplied URL is never navigated to, fetched, persisted, or logged.
export function recoveryCodeFromFailedRedirect(value){
 const message='認証コードを読み取れません。Safariのlocalhost画面でアドレス全体をコピーしてください。メール本文のリンクは使えません。';
 assert(typeof value==='string'&&value.length<=4096,message);
 let url;try{url=new URL(value.trim())}catch{throw Error(message)}
 assert((url.protocol==='http:'||url.protocol==='https:')&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&!url.username&&!url.password,message);
 const fragment=new URLSearchParams(url.hash.slice(1));
 if(fragment.has('error')||fragment.has('error_code')||url.searchParams.has('error')||url.searchParams.has('error_code'))throw Error('このリンクは無効または期限切れです。使用済みのメールは開き直さないでください。送信制限中は再送せずお待ちください。');
 assert(!url.hash&&!url.searchParams.has('error')&&!url.searchParams.has('error_code'),message);
 const codes=url.searchParams.getAll('code');
 assert(codes.length===1&&/^[A-Za-z0-9_-]{1,512}$/.test(codes[0]),message);
 return codes[0];
}
export async function exchangeRecovery(code,{send=request,storage=localStorage,now=Date.now}={}){
 assert(typeof code==='string'&&code.length>0&&code.length<=512&&recoveryPending(storage,now),'同じSafariで再設定を開始し、20分以内にメールのリンクを開いてください。');
 const pending=storage.getItem(RECOVERY_KEY),p=JSON.parse(pending);
 const result=await send('/auth/v1/token?grant_type=pkce',{method:'POST',body:{auth_code:code,code_verifier:p.verifier}});
 assert(typeof result.access_token==='string'&&result.access_token.length>20,'再設定の認証を確認できません。');
 if(storage.getItem(RECOVERY_KEY)===pending)storage.removeItem(RECOVERY_KEY);
 return result.access_token;
}
export async function changeRecoveredPassword(token,password,{send=request}={}){
 assert(typeof token==='string'&&token.length>20,'再設定の認証がありません。');
 assert(typeof password==='string'&&Array.from(password).length>=12&&password.length<=128,'新しいログイン用パスワードは12文字以上にしてください。');
 const result=await send('/auth/v1/user',{method:'PUT',token,body:{password}});
 assert(result&&typeof result.id==='string','変更の応答を確認できません。');
}

