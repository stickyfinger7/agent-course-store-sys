'use strict';
async function handler({method,action,rev,body,read,write}){
 if(method==='GET' && action==='state'){
   const state=await read();
   return String(state.rev)===rev?{same:true}:state;
 }
 if(method!=='POST'||!['status','open'].includes(action))return;
 const {key,id,to,value}=body;
 if(typeof key!=='string'||!/^[a-zA-Z0-9]{12,64}$/.test(key))throw Error('key');
 let payload;
 if(action==='open'){
   if(typeof value!=='boolean')throw Error('value');
   payload={key,value};
 }else{
   if(typeof id!=='string'||!id.trim()||id.length>64||![1,2,3,4].includes(to))throw Error('status');
   const order=(await read()).orders.find(o=>o.no===id);
   if(!order||order.status!==(to===4?0:to-1))
     throw Object.assign(Error('订单状态已变化，请核对小票'),{code:'P0001'});
   payload={key,id,to};
 }
 const message=await write(action,payload);
 return {...await read(),message};
}
module.exports=handler;
if(require.main===module)require('../shared/http.cjs')('B',__dirname,handler).catch(e=>{
 console.error('启动失败',e.code||e.message);process.exitCode=1;
});
