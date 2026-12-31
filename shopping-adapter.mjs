export function serializeShopping(data){
 if(!data||Object.keys(data).sort().join(',')!=='favorites,items'||![data.items,data.favorites].every(a=>Array.isArray(a)&&a.length<=5000))throw Error('買い物データの形式を確認できません');
 const seen=new Set();
 function list(a,items){
  return a.map(x=>{
   const keys=items?'done,id,name,store':'id,name,store';
   if(!x||Object.keys(x).sort().join(',')!==keys||typeof x.id!=='string'||!x.id||x.id.length>128||seen.has(x.id)||typeof x.name!=='string'||!x.name.trim()||x.name.length>60||!['ドラッグストア','１００均','スーパー','その他'].includes(x.store)||(items&&typeof x.done!=='boolean'))throw Error('既存の項目形式が異なるため同期を停止しました。控えを保存してください。');
   seen.add(x.id);
   return {id:x.id,name:x.name,store:x.store,...(items?{done:x.done}:{})};
  });
 }
 return JSON.stringify({items:list(data.items,true),favorites:list(data.favorites,false)});
}
