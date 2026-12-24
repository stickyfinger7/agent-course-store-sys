'use strict';
const $=q=>document.querySelector(q), demo=location.protocol==='file:';
const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const client=demo?'':sessionStorage.yjsClient ||= token();
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const clock=t=>new Date(t).toTimeString().slice(0,5);
let reading=false;
let state,busy=false,cancelled=false,timer,version=0,online=false;
function toast(message){
 clearTimeout(timer);
 $('output').textContent=message;
 $('output').hidden=false;
 timer=setTimeout(()=>$('output').hidden=true,3500);
}
function ticket(o){
 const action=['接单','叫号','确认取走'][o.status];
 const lines=o.lines.map(l=>'<h3><span>× '+esc(l.qty)+'</span>'+esc(state.menu[l.product][0])+'</h3><em>'+esc(l.sugar)+'</em>'+esc(l.ice)).join('');
 return '<article data-id="'+esc(o.no)+'"><div><strong>'+esc(o.no)+'</strong><small>'+clock(o.time)+' · '+esc(o.cups)+' 杯</small></div>'+lines+
 (action?'<footer>'+(demo&&o.status===0?'<button class="cancel" data-to="4">取消</button>':'')+'<button class="act" data-to="'+(o.status+1)+'">'+action+'</button></footer>':'')+'</article>';
}
function lock(){
 document.querySelectorAll('#board button,#toggle').forEach(b=>b.disabled=busy||!online);
}
function render(){
 if(!state)return;
 $('#mode').textContent=state.open?'● 接单中':'已暂停接单';
 $('#mode').className=state.open?'':'off';
 $('#toggle').textContent=state.open?'暂停接单':'恢复接单';
 $('#history').textContent=cancelled?'查看已完成':'查看已取消';
 const query=$('input').value.trim().toUpperCase();
 $('#board').innerHTML=[0,1,2,cancelled?4:3].map(i=>{
   const orders=state.orders.filter(o=>o.status===i&&o.no.toUpperCase().includes(query)).sort((a,b)=>i<3?a.time-b.time:b.time-a.time);
   return '<section><h2>'+rules.states[i]+'<span>'+orders.length+'</span></h2>'+(orders.map(ticket).join('')||'<p>'+(query?'无匹配订单':'暂无订单')+'</p>')+'</section>';
 }).join('');
 lock();
}
async function request(action,data){
 const rev=!data&&state?'&rev='+encodeURIComponent(state.rev):'';
 const r=await fetch('api/'+action+'?role=bar&client='+client+rev,{signal:AbortSignal.timeout(10000),...(data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,client,key:token()})}:{})});
 const result=await r.json();
 if(!r.ok)throw Error(result.error||'请求失败');
 return result;
}
async function sync(action='state',data){
 if(busy||(!data&&reading))return;
 reading=!data;
 const seq=++version;
 busy=!!data;
 lock();
 try{
   let next;
   if(demo){
     if(!state){
       const orders=[0,0,1,1,2,3].map((status,i)=>({status,no:'A0'+(36-i),time:Date.now()-(i+1)*90000,cups:i===1?2:1,lines:[{product:i%3,qty:i===1?2:1,sugar:rules.sugars[(i+1)%3],ice:rules.ices[i%3]}]}));
       next={orders,menu:rules.menu,open:true};
     }else{
       next=state;
       if(action==='open')next.open=data.value;
       if(action==='status')next.orders.find(o=>o.no===data.id).status=data.to;
     }
   }else next=await request(action,data);
   if(seq!==version)return;
   online=true;
   if(!next.same){state=next;render()}
   $('#link').textContent=demo?'演示模式 · 刷新重置样例订单':'共享库已连接 · '+state.stock.length+' 种物料';
   if(data)toast(action==='open'?(state.open?'已恢复接单':'已暂停，新单暂停受理'):data.to===2?'请 '+data.id+' 号取餐':data.id+' · '+rules.states[data.to]);
 }catch(e){
   if(seq!==version)return;
   online=false;
   $('#link').textContent='正在重新同步，请核对最新状态';
   if(data)toast(e.message);
 }finally{
   if(seq===version){reading=false;busy=false;lock()}
 }
}
$('#board').onclick=e=>{
 const b=e.target.closest('button');
 if(!b||busy||!online)return;
 const id=b.closest('article').dataset.id,to=Number(b.dataset.to);
 if(to===4&&!confirm('确认取消 '+id+' 订单？'))return;
 if(to===3&&!confirm('确认顾客已取走 '+id+' 的全部饮品？'))return;
 sync('status',{id,to});
};
$('#history').onclick=()=>{cancelled=!cancelled;render()};
$('#toggle').onclick=()=>sync('open',{value:!state.open});
$('input').oninput=render;
function tick(){$('time').textContent=new Date().toTimeString().slice(0,8)}
tick();setInterval(tick,1000);
sync();
if(!demo)setInterval(()=>sync(),2000);
