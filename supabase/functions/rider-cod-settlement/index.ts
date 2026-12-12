import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization,content-type,apikey,x-client-info","Access-Control-Allow-Methods":"POST,OPTIONS"};
const json=(v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{...cors,"Content-Type":"application/json"}});
const env=(n:string)=>{const v=Deno.env.get(n);if(!v)throw new Error(n+" is not configured");return v;};
async function verify(orderId:string,expected:number){
 const p=await fetch("https://famgateway.in/api/checkout-status.php?order_id="+encodeURIComponent(orderId),{headers:{Accept:"application/json"},signal:AbortSignal.timeout(10000)});
 const pb:any=await p.json().catch(()=>({}));if(!p.ok)throw new Error("FamGateway status check failed");
 const ps=String(pb?.payment_status??pb?.status??"").toLowerCase();
 if(["failed","expired","cancelled","canceled"].includes(ps))return {status:"failed"};
 if(ps!=="success")return {status:"pending"};
 const v=await fetch("https://famgateway.in/api/verify-order.php?order_id="+encodeURIComponent(orderId),{headers:{"X-Api-Key":env("FAMGATEWAY_API_KEY"),Accept:"application/json"},signal:AbortSignal.timeout(15000)});
 const vb:any=await v.json().catch(()=>({}));if(!v.ok)throw new Error("FamGateway verification failed");
 const d=vb?.data&&typeof vb.data==="object"?vb.data:vb;
 const st=String(d?.payment_status??d?.status??vb?.payment_status??vb?.status??"").toLowerCase();
 const id=String(d?.order_id??vb?.order_id??"");
 const amount=Number(d?.amount??d?.payable_amount??vb?.amount);
 const utr=String(d?.utr??d?.bank_utr??d?.bank_utr_id??vb?.utr??"").trim();
 if(id&&id!==orderId)return {status:"pending"};
 if(st!=="success"||!Number.isFinite(amount)||Math.abs(amount-expected)>=0.01||!/^\\d{10,16}$/.test(utr))return {status:"pending"};
 return {status:"verified",utr};
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{headers:cors});
 if(req.method!=="POST")return json({error:"POST only"},405);
 try{
  const url=env("SUPABASE_URL"),service=env("SUPABASE_SERVICE_ROLE_KEY"),auth=req.headers.get("Authorization")||"";
  const userClient=createClient(url,env("SUPABASE_ANON_KEY"),{global:{headers:{Authorization:auth}}});
  const {data:{user},error:ae}=await userClient.auth.getUser();if(ae||!user)return json({error:"Rider login required"},401);
  const admin=createClient(url,service),body:any=await req.json().catch(()=>({})),action=String(body.action||"");
  const {data:rider,error:rr}=await admin.from("riders").select("id,full_name,name,phone").eq("auth_user_id",user.id).maybeSingle();
  if(rr||!rider)return json({error:"Rider account not found"},403);
  if(action==="summary"){
   const [{data:orders,error:oe},{data:payments,error:pe}]=await Promise.all([
    admin.from("orders").select("order_id,total_amount,final_amount,total,payment_mode,payment_method,status").eq("rider_id",rider.id).ilike("status","delivered"),
    admin.from("rider_cod_remittance_payments").select("id,amount,status,utr,created_at,verified_at,order_ids,gateway_order_id,payment_url").eq("rider_id",rider.id).order("created_at",{ascending:false}).limit(30)
   ]);
   if(oe||pe)throw oe||pe;
   const paid=new Set((payments||[]).filter(p=>p.status==="verified").flatMap(p=>p.order_ids||[]));
   const cod=(orders||[]).filter(o=>["cod","cash","cash on delivery"].includes(String(o.payment_mode||"").trim().toLowerCase())||["cod","cash","cash on delivery"].includes(String(o.payment_method||"").trim().toLowerCase()));
   const dueOrders=cod.filter(o=>o.order_id&&!paid.has(o.order_id));
   const due=dueOrders.reduce((s,o)=>s+(Number(o.total_amount)>0?Number(o.total_amount):Number(o.final_amount)>0?Number(o.final_amount):Number(o.total)||0),0);
   const pending=(payments||[]).find(p=>["pending","gateway_opened"].includes(p.status));
   return json({due_amount:Number(due.toFixed(2)),due_orders:dueOrders.length,pending_payment:pending?{id:pending.id,amount:pending.amount,status:pending.status,payment_url:pending.payment_url}:null,history:(payments||[]).map(p=>({id:p.id,amount:p.amount,status:p.status,utr:p.utr,created_at:p.created_at,verified_at:p.verified_at}))});
  }
  if(action==="create"){
   const {data:intent,error:ie}=await userClient.rpc("create_rider_cod_remittance");
   if(ie||!intent)return json({error:ie?.message||"Could not calculate COD due"},400);
   const id=String(intent.payment_id),amount=Number(intent.amount);
   const {data:row,error:re}=await admin.from("rider_cod_remittance_payments").select("*").eq("id",id).eq("rider_id",rider.id).eq("auth_user_id",user.id).maybeSingle();
   if(re||!row)return json({error:"COD settlement record not found"},404);
   if(row.status==="verified")return json({status:"paid",amount:row.amount});
   if(row.status==="gateway_opened"&&row.payment_url)return json({payment_id:id,amount:row.amount,payment_url:row.payment_url,status:"gateway_opened"});
   const phone=String(rider.phone||"").replace(/\\D/g,"").slice(-10);
   if(!(amount>0)||amount>500000||!/^\\d{10}$/.test(phone))return json({error:"Check settlement amount and verified rider mobile number"},400);
   const payload={amount:Number(amount.toFixed(2)),customer_name:String(rider.full_name||rider.name||"MediFinder Rider").slice(0,120),customer_phone:phone,customer_email:String(user.email||"").slice(0,180),redirect_url:"https://www.medifinderindia.com/rider.html?cod_payment_id="+encodeURIComponent(id)};
   const response=await fetch("https://famgateway.in/api/create-order",{method:"POST",headers:{"Content-Type":"application/json","X-Api-Key":env("FAMGATEWAY_API_KEY"),Accept:"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)}).catch(()=>null);
   if(!response)return json({error:"FamGateway request timed out. Reopen settlement and check status before retrying."},202);
   const raw=await response.text();let result:any={};try{result=JSON.parse(raw)}catch{}
   const d=result?.data&&typeof result.data==="object"?result.data:result;
   const gatewayId=String(d?.order_id||"");const paid=Number(d?.payable_amount??d?.amount);let checkout:URL|null=null;try{checkout=new URL(String(d?.checkout_url||""))}catch{}
   if(!response.ok||String(result?.status||"").toLowerCase()!=="success"||!gatewayId||!Number.isFinite(paid)||Math.abs(paid-amount)>=0.01||!checkout||checkout.protocol!=="https:"||checkout.hostname!=="famgateway.in"||checkout.pathname!=="/pay.php")return json({error:"FamGateway did not return a valid checkout link. No payment was recorded."},502);
   const {error:ue}=await admin.from("rider_cod_remittance_payments").update({status:"gateway_opened",gateway_order_id:gatewayId,payment_url:checkout.toString()}).eq("id",id).eq("status","pending");
   if(ue)throw ue;
   return json({payment_id:id,amount,payment_url:checkout.toString(),status:"gateway_opened"});
  }
  if(action==="status"){
   const id=String(body.payment_id||"");
   const {data:row,error:re}=await admin.from("rider_cod_remittance_payments").select("*").eq("id",id).eq("rider_id",rider.id).eq("auth_user_id",user.id).maybeSingle();
   if(re||!row)return json({error:"Settlement not found"},404);
   if(row.status==="verified")return json({status:"paid",amount:row.amount,utr:row.utr});
   if(row.status==="failed")return json({status:"failed"});
   if(row.status!=="gateway_opened"||!row.gateway_order_id)return json({status:"pending"});
   const checked=await verify(row.gateway_order_id,Number(row.amount));
   if(checked.status==="failed"){
    await admin.from("rider_cod_remittance_payments").update({status:"failed"}).eq("id",row.id).eq("status","gateway_opened");
    return json({status:"failed"});
   }
   if(checked.status!=="verified")return json({status:"pending"},202);
   const {error:ue}=await admin.from("rider_cod_remittance_payments").update({status:"verified",utr:checked.utr,verified_at:new Date().toISOString()}).eq("id",row.id).eq("status","gateway_opened");
   if(ue)throw ue;
   return json({status:"paid",amount:row.amount,utr:checked.utr});
  }
  return json({error:"Unknown action"},400);
 }catch(e){console.error("rider COD settlement",e);return json({error:e instanceof Error?e.message:"Settlement service error"},500)}
});