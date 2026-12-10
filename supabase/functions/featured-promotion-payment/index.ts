import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization,content-type,apikey,x-client-info,x-client-version,x-client-platform,x-client-runtime","Access-Control-Allow-Methods":"POST,GET,OPTIONS"};
const json=(v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{...cors,"Content-Type":"application/json"}});
const env=(n:string)=>{const v=Deno.env.get(n);if(!v)throw new Error(n+" is not configured");return v;};
const base="https://rnpbglinkpsikeszcjcl.supabase.co/functions/v1/featured-promotion-payment";
async function check(orderId:string,expected:number){
 const p=await fetch("https://famgateway.in/api/checkout-status.php?order_id="+encodeURIComponent(orderId),{headers:{Accept:"application/json"},signal:AbortSignal.timeout(10000)});
 const pb:any=await p.json().catch(()=>({}));if(!p.ok)throw new Error("FamGateway status check failed");
 const ps=String(pb?.payment_status??pb?.status??"").toLowerCase();
 if(["expired","failed","cancelled","canceled"].includes(ps))return {status:"failed"};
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
 return {status:"verified",amount,utr};
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{headers:cors});
 const url=new URL(req.url),action=url.searchParams.get("action")||"";
 try{
  const supa=env("SUPABASE_URL"),admin=createClient(supa,env("SUPABASE_SERVICE_ROLE_KEY"));
  if(req.method==="GET"&&action==="return"){
   const paymentId=url.searchParams.get("payment_id")||"";
   if(paymentId){
    const {data:pay}=await admin.from("featured_promotion_payments").select("*").eq("id",paymentId).maybeSingle();
    if(pay&&pay.status==="gateway_opened"&&pay.gateway_order_id){
     const checked=await check(String(pay.gateway_order_id),Number(pay.amount));
     if(checked.status==="verified"){
      const now=new Date().toISOString();
      await admin.from("featured_promotion_payments").update({status:"verified",utr:checked.utr,verified_at:now,updated_at:now}).eq("id",pay.id).eq("status","gateway_opened");
      await admin.from("promotions").update({status:"active",is_active:true}).eq("id",pay.promotion_id).eq("merchant_id",pay.merchant_id).eq("status","pending_payment");
     }else if(checked.status==="failed"){
      await admin.from("featured_promotion_payments").update({status:"failed",updated_at:new Date().toISOString()}).eq("id",pay.id);
     }
    }
   }
   return Response.redirect("https://www.medifinderindia.com/marchent.html#promotions",303);
  }
  if(req.method!=="POST")return json({error:"POST only"},405);
  const auth=req.headers.get("Authorization")||"";
  const userClient=createClient(supa,env("SUPABASE_ANON_KEY"),{global:{headers:{Authorization:auth}}});
  const {data:{user},error:ae}=await userClient.auth.getUser();if(ae||!user)return json({error:"Merchant login required"},401);
  const body:any=await req.json().catch(()=>({}));
   let {data:merchant,error:me}=await admin.from("merchants").select("id,phone,merchant_name,shop_name").eq("auth_user_id",user.id).order("id",{ascending:true}).limit(1).maybeSingle();
   if((me||!merchant)&&user.email){
    const fallback=await admin.from("merchants").select("id,phone,merchant_name,shop_name").eq("email",user.email).order("id",{ascending:true}).limit(1).maybeSingle();
    if(!fallback.error&&fallback.data){merchant=fallback.data;me=null;}
   }
  if(me||!merchant)return json({error:"Merchant account not found"},403);
  if(action==="create"){
   const promoId=String(body.promotion_id||"");
   const {data:promo,error:pe}=await admin.from("promotions").select("id,merchant_id,budget,status,type").eq("id",promoId).eq("merchant_id",merchant.id).maybeSingle();
   if(pe||!promo||promo.type!=="featured"||promo.status!=="pending_payment")return json({error:"Pending featured promotion not found"},404);
   const amount=Number(promo.budget),phone=String(merchant.phone||"").replace(/\D/g,"").slice(-10);
   if(!Number.isFinite(amount)||amount<=0||amount>100000||!/^\d{10}$/.test(phone))return json({error:"Check promotion amount and merchant phone number"},400);
   const {data:row,error:ie}=await admin.from("featured_promotion_payments").insert({promotion_id:promo.id,merchant_id:merchant.id,auth_user_id:user.id,amount,status:"pending"}).select("id").single();
   if(ie||!row)throw new Error("Could not initialize secure promotion payment");
   const payload={amount:Number(amount.toFixed(2)),customer_name:String(merchant.merchant_name||merchant.shop_name||"MediFinder Merchant").slice(0,120),customer_phone:phone,customer_email:String(user.email||"").slice(0,180),redirect_url:base+"?action=return&payment_id="+encodeURIComponent(row.id),webhook_url:"https://rnpbglinkpsikeszcjcl.supabase.co/functions/v1/famgateway-checkout?action=webhook"};
   const response=await fetch("https://famgateway.in/api/create-order",{method:"POST",headers:{"Content-Type":"application/json","X-Api-Key":env("FAMGATEWAY_API_KEY"),Accept:"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)}).catch(()=>null);
   if(!response)return json({error:"FamGateway request timed out. Check promotion payment status before retrying."},202);
   const raw=await response.text();let result:any={};try{result=JSON.parse(raw);}catch{}
   const d=result?.data&&typeof result.data==="object"?result.data:result;
   const gatewayId=String(d?.order_id||"");const paid=Number(d?.payable_amount??d?.amount);let checkout:URL|null=null;try{checkout=new URL(String(d?.checkout_url||d?.payment_url||d?.url||""));}catch{}
   if(!response.ok||String(result?.status||"").toLowerCase()!=="success"||!gatewayId||!Number.isFinite(paid)||Math.abs(paid-amount)>=0.01||!checkout||checkout.protocol!=="https:"||checkout.hostname!=="famgateway.in"||checkout.pathname!=="/pay.php"){
    await admin.from("featured_promotion_payments").update({status:"failed"}).eq("id",row.id);
    return json({error:"FamGateway did not return a valid checkout link. No promotion was activated."},502);
   }
   const {error:se}=await admin.from("featured_promotion_payments").update({status:"gateway_opened",gateway_order_id:gatewayId,payment_url:checkout.toString(),updated_at:new Date().toISOString()}).eq("id",row.id);
   if(se)throw new Error("Could not save FamGateway checkout session");
   return json({payment_url:checkout.toString(),amount,order_id:gatewayId,status:"gateway_opened"});
  }
  if(action==="status"){
   const id=String(body.payment_id||"");
   const {data:row,error:re}=await admin.from("featured_promotion_payments").select("*").eq("id",id).eq("merchant_id",merchant.id).maybeSingle();
   if(re||!row)return json({error:"Promotion payment not found"},404);
   if(row.status==="verified")return json({status:"active"});
   if(row.status==="failed")return json({status:"failed"});
   if(row.status!=="gateway_opened"||!row.gateway_order_id)return json({status:row.status});
   const checked=await check(row.gateway_order_id,Number(row.amount));
   if(checked.status==="failed"){await admin.from("featured_promotion_payments").update({status:"failed",updated_at:new Date().toISOString()}).eq("id",row.id);return json({status:"failed"});}
   if(checked.status!=="verified")return json({status:"pending"},202);
   const now=new Date().toISOString();
   const {error:ue}=await admin.from("featured_promotion_payments").update({status:"verified",utr:checked.utr,verified_at:now,updated_at:now}).eq("id",row.id).eq("status","gateway_opened");
   if(ue)throw ue;
   const {error:fe}=await admin.from("promotions").update({status:"active",is_active:true}).eq("id",row.promotion_id).eq("merchant_id",merchant.id).eq("status","pending_payment");
   if(fe)throw fe;
   return json({status:"active",amount:checked.amount});
  }
  return json({error:"Unknown action"},400);
 }catch(e){return json({error:e instanceof Error?e.message:"Request failed"},400);}
});