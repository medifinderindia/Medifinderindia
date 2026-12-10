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
async function verifyWebhookSignature(raw:string,signature:string){
 if(!signature)return false;
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(env("FAMGATEWAY_API_KEY")),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const digest=new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(raw)));
 const expected=Array.from(digest).map(b=>b.toString(16).padStart(2,"0")).join("");
 if(signature.length!==expected.length)return false;
 let diff=0;for(let i=0;i<signature.length;i++)diff|=signature.toLowerCase().charCodeAt(i)^expected.charCodeAt(i);
 return diff===0;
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
  if(req.method==="POST"&&action==="webhook"){
   const raw=await req.text(),signature=req.headers.get("x-famgateway-signature")||req.headers.get("x-webhook-signature")||"";
   if(!await verifyWebhookSignature(raw,signature))return json({error:"Invalid webhook signature"},401);
   let event:any={};try{event=JSON.parse(raw);}catch{return json({error:"Invalid JSON"},400);}
   const gatewayId=String(event?.order_id||"").trim();if(!gatewayId)return json({error:"order_id required"},400);
   const {data:pay,error:lookupError}=await admin.from("featured_promotion_payments").select("*").eq("gateway_order_id",gatewayId).maybeSingle();
   if(lookupError)throw lookupError;if(!pay)return json({status:"ignored"});
   const checked=await check(gatewayId,Number(pay.amount));
   if(checked.status!=="verified")return json({status:checked.status});
   const now=new Date().toISOString();
   const {error:payError}=await admin.from("featured_promotion_payments").update({status:"verified",utr:checked.utr,verified_at:now,updated_at:now}).eq("id",pay.id).in("status",["gateway_opened","pending"]);
   if(payError)throw payError;
   const {error:promoError}=await admin.from("promotions").update({status:"active",is_active:true}).eq("id",pay.promotion_id).eq("merchant_id",pay.merchant_id).eq("status","pending_payment");
   if(promoError)throw promoError;
   return json({status:"active",promotion_id:pay.promotion_id});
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
   const {data:existing}=await admin.from("featured_promotion_payments").select("*").eq("promotion_id",promo.id).eq("merchant_id",merchant.id).in("status",["pending","gateway_opened"]).order("created_at",{ascending:false}).limit(1).maybeSingle();
   if(existing){
    if(existing.status==="pending"&&!existing.gateway_order_id){
     const startedAt=Date.parse(existing.updated_at||existing.created_at||"");
     if(Number.isFinite(startedAt)&&Date.now()-startedAt>=6*60*1000){
      await admin.from("featured_promotion_payments").update({status:"failed",updated_at:new Date().toISOString()}).eq("id",existing.id).eq("status","pending");
     }else return json({status:"processing",notice:"The previous FamGateway request is still being reconciled. Wait a few minutes before retrying."},202);
    }else if(existing.status==="gateway_opened"&&existing.gateway_order_id&&existing.payment_url){
     const checked=await check(String(existing.gateway_order_id),Number(existing.amount));
     if(checked.status==="verified"){
      const now=new Date().toISOString();
      await admin.from("featured_promotion_payments").update({status:"verified",utr:checked.utr,verified_at:now,updated_at:now}).eq("id",existing.id).eq("status","gateway_opened");
      await admin.from("promotions").update({status:"active",is_active:true}).eq("id",promo.id).eq("merchant_id",merchant.id).eq("status","pending_payment");
      return json({status:"active",amount:checked.amount});
     }
     if(checked.status!=="failed")return json({payment_url:existing.payment_url,amount:existing.amount,order_id:existing.gateway_order_id,status:"gateway_opened",reused:true});
     await admin.from("featured_promotion_payments").update({status:"failed",updated_at:new Date().toISOString()}).eq("id",existing.id);
    }else{
     return json({status:"processing",notice:"A promotion payment request is already being reconciled. Do not pay again or create another payment."},202);
    }
   }
   const amount=Number(promo.budget),phone=String(merchant.phone||"").replace(/\D/g,"").slice(-10);
   if(!Number.isFinite(amount)||amount<=0||amount>100000||!/^\d{10}$/.test(phone))return json({error:"Check promotion amount and merchant phone number"},400);
   const {data:row,error:ie}=await admin.from("featured_promotion_payments").insert({promotion_id:promo.id,merchant_id:merchant.id,auth_user_id:user.id,amount,status:"pending"}).select("id").single();
   if(ie||!row)throw new Error("Could not initialize secure promotion payment");
   const payload={amount:Number(amount.toFixed(2)),customer_name:String(merchant.merchant_name||merchant.shop_name||"MediFinder Merchant").slice(0,120),customer_phone:phone,customer_email:String(user.email||"").slice(0,180),redirect_url:base+"?action=return&payment_id="+encodeURIComponent(row.id),webhook_url:base+"?action=webhook"};
   const response=await fetch("https://famgateway.in/api/create-order",{method:"POST",headers:{"Content-Type":"application/json","X-Api-Key":env("FAMGATEWAY_API_KEY"),Accept:"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)}).catch(()=>null);
   if(!response)return json({error:"FamGateway request timed out. Check promotion payment status before retrying."},202);
   const raw=await response.text();let result:any={};try{result=JSON.parse(raw);}catch{}
   const d=result?.data&&typeof result.data==="object"?result.data:result;
   const gatewayId=String(d?.order_id||d?.id||"");const paid=Number(d?.payable_amount??d?.amount);let checkout:URL|null=null;try{checkout=new URL(String(d?.checkout_url||d?.payment_url||d?.url||""));}catch{}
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