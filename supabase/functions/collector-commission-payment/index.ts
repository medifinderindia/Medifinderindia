import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization,content-type,apikey,x-client-info","Access-Control-Allow-Methods":"POST,OPTIONS"};
const json=(v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{...cors,"Content-Type":"application/json"}});
const env=(n:string)=>{const v=Deno.env.get(n);if(!v)throw new Error(n+" is not configured");return v;};
const base="https://rnpbglinkpsikeszcjcl.supabase.co/functions/v1/collector-commission-payment";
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
 if(st!=="success"||!Number.isFinite(amount)||Math.abs(amount-expected)>=0.01||!/^\d{10,16}$/.test(utr))return {status:"pending"};
 return {status:"verified",utr};
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{headers:cors});
 if(req.method!=="POST")return json({error:"POST only"},405);
 try{
  const url=env("SUPABASE_URL"),service=env("SUPABASE_SERVICE_ROLE_KEY"),auth=req.headers.get("Authorization")||"";
  const userClient=createClient(url,env("SUPABASE_ANON_KEY"),{global:{headers:{Authorization:auth}}});
  const {data:{user},error:ae}=await userClient.auth.getUser();if(ae||!user)return json({error:"Collector login required"},401);
  const admin=createClient(url,service),body:any=await req.json().catch(()=>({})),action=String(body.action||"");
  const {data:collector}=await admin.from("sample_collectors").select("id,full_name,phone").eq("auth_user_id",user.id).eq("active",true).maybeSingle();
  if(!collector)return json({error:"Active collector account not found"},403);
  if(action==="create"){
   const {data:intent,error:ie}=await userClient.rpc("create_collector_commission_payment");
   if(ie||!intent)return json({error:ie?.message||"Could not calculate outstanding commission"},400);
   const amount=Number(intent.amount),id=String(intent.payment_id),phone=String(collector.phone||"").replace(/\D/g,"").slice(-10);
   if(!(amount>0)||amount>100000||!/^\d{10}$/.test(phone))return json({error:"Check outstanding amount and collector mobile number"},400);
   const payload={amount:Number(amount.toFixed(2)),customer_name:String(collector.full_name||"MediFinder Collector").slice(0,120),customer_phone:phone,customer_email:String(user.email||"").slice(0,180),redirect_url:"https://www.medifinderindia.com/blood-patner.html?commission_payment_id="+encodeURIComponent(id),webhook_url:"https://rnpbglinkpsikeszcjcl.supabase.co/functions/v1/famgateway-checkout?action=webhook"};
   const response=await fetch("https://famgateway.in/api/create-order",{method:"POST",headers:{"Content-Type":"application/json","X-Api-Key":env("FAMGATEWAY_API_KEY"),Accept:"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)}).catch(()=>null);
   if(!response)return json({error:"FamGateway request timed out. Check payment status before retrying."},202);
   const raw=await response.text();let result:any={};try{result=JSON.parse(raw)}catch{}
   const d=result?.data&&typeof result.data==="object"?result.data:result;
   const gatewayId=String(d?.order_id||"");const paid=Number(d?.payable_amount??d?.amount);let checkout:URL|null=null;try{checkout=new URL(String(d?.checkout_url||""))}catch{}
   if(!response.ok||String(result?.status||"").toLowerCase()!=="success"||!gatewayId||!Number.isFinite(paid)||Math.abs(paid-amount)>=0.01||!checkout||checkout.protocol!=="https:"||checkout.hostname!=="famgateway.in"||checkout.pathname!=="/pay.php"){
    await admin.from("collector_commission_payments").update({status:"failed"}).eq("id",id);
    await admin.from("collector_earnings").update({commission_payment_id:null}).eq("commission_payment_id",id);
    return json({error:"FamGateway did not return a valid checkout link. No payment was recorded."},502);
   }
   const {error:se}=await admin.from("collector_commission_payments").update({status:"gateway_opened",gateway_order_id:gatewayId,payment_url:checkout.toString()}).eq("id",id);
   if(se)throw se;
   return json({payment_id:id,amount,payment_url:checkout.toString(),status:"gateway_opened"});
  }
  if(action==="status"){
   const id=String(body.payment_id||"");
   const {data:row,error:re}=await admin.from("collector_commission_payments").select("*").eq("id",id).eq("collector_id",collector.id).eq("auth_user_id",user.id).maybeSingle();
   if(re||!row)return json({error:"Commission payment not found"},404);
   if(row.status==="verified")return json({status:"paid",amount:row.amount,utr:row.utr});
   if(row.status==="failed")return json({status:"failed"});
   if(row.status!=="gateway_opened"||!row.gateway_order_id)return json({status:row.status});
   const checked=await verify(row.gateway_order_id,Number(row.amount));
   if(checked.status==="failed"){
    await admin.from("collector_commission_payments").update({status:"failed"}).eq("id",row.id).eq("status","gateway_opened");
    await admin.from("collector_earnings").update({commission_payment_id:null}).eq("commission_payment_id",row.id);
    return json({status:"failed"});
   }
   if(checked.status!=="verified")return json({status:"pending"},202);
   const now=new Date().toISOString();
   const {error:ue}=await admin.from("collector_commission_payments").update({status:"verified",utr:checked.utr,verified_at:now}).eq("id",row.id).eq("status","gateway_opened");
   if(ue)throw ue;
   return json({status:"paid",amount:row.amount,utr:checked.utr});
  }
  return json({error:"Unknown action"},400);
 }catch(e){console.error("collector commission payment",e);return json({error:e instanceof Error?e.message:"Payment service error"},500)}
});