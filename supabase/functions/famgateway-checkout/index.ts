import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization,content-type,apikey,x-client-info,x-client-version,x-client-platform,x-client-runtime",
  "Access-Control-Allow-Methods": "POST,GET,OPTIONS"
};
const json = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status:s, headers:{...cors,"Content-Type":"application/json"} });
const env = (n:string) => { const v=Deno.env.get(n); if(!v) throw new Error(n+" is not configured in Supabase Edge Function Secrets"); return v; };
const baseUrl = "https://rnpbglinkpsikeszcjcl.supabase.co/functions/v1/famgateway-checkout";
const callbackUrl = (draftId:string) => baseUrl+"?action=return&draft_id="+encodeURIComponent(draftId);

async function verifyFamGateway(orderId:string) {
  // Public status endpoint is designed for frequent 3-second checkout polling.
  // It exposes no API key; a "success" result is only a signal to perform the
  // authoritative authenticated verification below before fulfilling an order.
  const publicUrl="https://famgateway.in/api/checkout-status.php?order_id="+encodeURIComponent(orderId);
  const publicResponse=await fetch(publicUrl,{headers:{"Accept":"application/json"},signal:AbortSignal.timeout(10000)});
  const publicBody=await publicResponse.json().catch(()=>({}));
  if(!publicResponse.ok) throw new Error("FamGateway checkout status check failed (HTTP "+publicResponse.status+")");
  const publicStatus=String(publicBody?.payment_status??publicBody?.status??"").toLowerCase();
  if(publicStatus==="expired"||publicStatus==="failed"||publicStatus==="cancelled"||publicStatus==="canceled") {
    return {raw:publicBody,data:publicBody,status:publicStatus};
  }
  if(publicStatus!=="success") return {raw:publicBody,data:publicBody,status:"pending"};
  // Never finalize from the public status response alone. Confirm the exact
  // order, amount and bank UTR with the authenticated server-to-server API.
  const apiKey=env("FAMGATEWAY_API_KEY");
  const endpoint="https://famgateway.in/api/verify-order.php?order_id="+encodeURIComponent(orderId);
  const response=await fetch(endpoint,{headers:{"X-Api-Key":apiKey,"Accept":"application/json"},signal:AbortSignal.timeout(15000)});
  const body=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error("FamGateway authoritative verification failed (HTTP "+response.status+")");
  const data=body?.data && typeof body.data==="object" ? body.data : body;
  const status=String(data?.payment_status??data?.status??body?.payment_status??body?.status??"").toLowerCase();
  if(!["success","pending","expired","failed","cancelled","canceled"].includes(status)) throw new Error("FamGateway returned an unrecognized verification response");
  return {raw:body,data,status};
}
async function reconcile(admin:any,draft:any) {
  const checked=await verifyFamGateway(String(draft.gateway_order_id));
  const data=checked.data;
  const returnedId=String(data?.order_id??checked.raw?.order_id??"");
  const amount=Number(data?.amount??data?.payable_amount??checked.raw?.amount);
  const utr=String(data?.utr??data?.bank_utr??data?.bank_utr_id??checked.raw?.utr??"").trim();
  if(returnedId && returnedId!==String(draft.gateway_order_id)) return {status:"pending"};
  if(["expired","failed","cancelled","canceled"].includes(checked.status)) {
    const {data:failed,error}=await admin.from("gateway_payment_drafts").update({status:"failed"}).eq("id",draft.id).eq("status","gateway_opened").select("id").maybeSingle();
    if(error) throw new Error("Could not record failed FamGateway payment");
    return {status:failed?"failed":"pending",notice:"FamGateway confirmed payment failed or expired."};
  }
  if(checked.status!=="success" || !Number.isFinite(amount) || Math.abs(amount-Number(draft.gateway_amount))>=0.01 || !/^\d{10,16}$/.test(utr)) return {status:"pending"};
  const {error}=await admin.from("gateway_payment_drafts").update({status:"verified",utr,verified_at:new Date().toISOString()}).eq("id",draft.id).eq("status","gateway_opened");
  if(error) throw new Error("Verified FamGateway payment could not be recorded");
  const {data:finalized,error:finalError}=await admin.rpc("finalize_gateway_draft",{p_draft_id:draft.id});
  if(finalError) return {status:"verified",order_id:draft.order_id,notice:"Payment verified; order confirmation will retry."};
  return {status:"finalized",order_id:draft.order_id,amount,utr,finalization:finalized};
}
async function validWebhook(raw:string,signature:string,key:string) {
  if(!signature) return false;
  const cryptoKey=await crypto.subtle.importKey("raw",new TextEncoder().encode(key),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const digest=new Uint8Array(await crypto.subtle.sign("HMAC",cryptoKey,new TextEncoder().encode(raw)));
  const expected=Array.from(digest).map(b=>b.toString(16).padStart(2,"0")).join("");
  if(signature.length!==expected.length) return false;
  let diff=0; for(let i=0;i<signature.length;i++) diff|=signature.toLowerCase().charCodeAt(i)^expected.charCodeAt(i);
  return diff===0;
}

Deno.serve(async(req:Request)=>{
  if(req.method==="OPTIONS") return new Response(null,{headers:cors});
  const url=new URL(req.url),action=url.searchParams.get("action")||"";
  try {
    if(req.method==="GET" && action==="return") {
      const draftId=url.searchParams.get("draft_id")||"";
      if(!/^MFD-[0-9a-f-]{20,}$/i.test(draftId)) return Response.redirect("https://www.medifinderindia.com/payment-return.html?status=invalid",303);
      return Response.redirect("https://www.medifinderindia.com/payment-return.html?draft_id="+encodeURIComponent(draftId),303);
    }
    const supabaseUrl=env("SUPABASE_URL"),serviceKey=env("SUPABASE_SERVICE_ROLE_KEY");
    const admin=createClient(supabaseUrl,serviceKey);

    if(req.method==="POST" && action==="webhook") {
      const raw=await req.text();
      const key=env("FAMGATEWAY_API_KEY");
      const signature=req.headers.get("X-FamGateway-Signature")||"";
      if(!await validWebhook(raw,signature,key)) return json({error:"Invalid FamGateway webhook signature"},401);
      let event:any={}; try{event=JSON.parse(raw);}catch{return json({error:"Invalid JSON"},400);}
      const eventName=String(event?.event||req.headers.get("X-FamGateway-Event")||"").toLowerCase();
      const eventStatus=String(event?.status||"").toLowerCase();
      if(eventName!=="payment.success" && eventStatus!=="success") return json({status:"ignored"});
      const gatewayId=String(event?.order_id||"").trim();
      if(!gatewayId) return json({error:"order_id required"},400);
      // FamGateway dashboard's signed test-delivery uses a synthetic TEST-* order ID.
      // Acknowledge it without touching any real payment draft or order.
      if(/^TEST[-_]/i.test(gatewayId)) return json({status:"test_received",test:true});

      // Collector COD commission receipts share the existing FamGateway webhook.
      // A signed success event must match the saved gateway order, exact amount,
      // and bank UTR before the commission is marked paid.
      const {data:commissionPayment,error:commissionLookupError}=await admin
        .from("collector_commission_payments")
        .select("id,collector_id,amount,status,gateway_order_id")
        .eq("gateway_order_id",gatewayId)
        .maybeSingle();
      if(commissionLookupError) return json({error:"Could not look up collector commission payment"},500);
      if(commissionPayment) {
        if(commissionPayment.status==="verified") return json({status:"commission_already_verified",payment_id:commissionPayment.id});
        if(commissionPayment.status!=="gateway_opened") return json({status:commissionPayment.status||"pending"});
        const commissionAmount=Number(event?.payable_amount??event?.amount);
        const commissionUtr=String(event?.utr||"").trim();
        if(!Number.isFinite(commissionAmount)||Math.abs(commissionAmount-Number(commissionPayment.amount))>=0.01||!/^\d{10,16}$/.test(commissionUtr)) {
          console.warn("FamGateway collector commission webhook mismatch",{amount_matches:Number.isFinite(commissionAmount)&&Math.abs(commissionAmount-Number(commissionPayment.amount))<0.01,utr_valid:/^\d{10,16}$/.test(commissionUtr)});
          return json({error:"Collector commission webhook details did not match the payment"},422);
        }
        const {data:savedCommission,error:commissionSaveError}=await admin
          .from("collector_commission_payments")
          .update({status:"verified",utr:commissionUtr,verified_at:new Date().toISOString()})
          .eq("id",commissionPayment.id)
          .eq("status","gateway_opened")
          .select("id")
          .maybeSingle();
        if(commissionSaveError) return json({error:"Could not save verified collector commission payment"},500);
        return json({status:savedCommission?"commission_verified":"commission_already_verified",payment_id:commissionPayment.id,amount:commissionAmount,utr:commissionUtr});
      }

      const {data:draft,error}=await admin.from("gateway_payment_drafts").select("id,order_id,status,gateway_order_id,gateway_amount").eq("gateway_order_id",gatewayId).maybeSingle();
      if(error) return json({error:"Could not look up payment draft"},500);
      if(!draft) return json({error:"Payment draft not found"},404);
      if(draft.status==="finalized") return json({status:"already_finalized",order_id:draft.order_id});
      if(draft.status!=="gateway_opened" && draft.status!=="verified") return json({status:draft.status});
      const amount=Number(event?.payable_amount??event?.amount);
      const utr=String(event?.utr||"").trim();
      if(!Number.isFinite(amount)||Math.abs(amount-Number(draft.gateway_amount))>=0.01||!/^\d{10,16}$/.test(utr)) {
        console.warn("FamGateway signed webhook did not match draft",{order_id_present:true,amount_matches:Number.isFinite(amount)&&Math.abs(amount-Number(draft.gateway_amount))<0.01,utr_valid:/^\d{10,16}$/.test(utr)});
        return json({error:"Webhook payment details did not match the order"},422);
      }
      const {error:saveError}=await admin.from("gateway_payment_drafts").update({status:"verified",utr,verified_at:new Date().toISOString()}).eq("id",draft.id).in("status",["gateway_opened","verified"]);
      if(saveError) return json({error:"Could not save verified webhook payment"},500);
      const {data:finalized,error:finalError}=await admin.rpc("finalize_gateway_draft",{p_draft_id:draft.id});
      if(finalError) return json({error:"Payment verified; order finalization will retry"},500);
      return json({status:"finalized",order_id:draft.order_id,amount,utr,finalization:finalized});
    }

    if(req.method!=="POST") return json({error:"POST only"},405);
    const auth=req.headers.get("Authorization")||"";
    const userClient=createClient(supabaseUrl,env("SUPABASE_ANON_KEY"),{global:{headers:{Authorization:auth}}});
    const {data:{user},error:authError}=await userClient.auth.getUser();
    if(authError||!user) return json({error:"Authentication required"},401);
    const body=await req.json().catch(()=>({}));

    if(action==="draft") {
      const amount=Number(body.amount);
      const orderId=String(body.order_id||"").trim();
      const mobile=String(body.mobile||"").replace(/\D/g,"").slice(-10);
      const payload=body.checkout_payload;
      if(!/^ORD-[A-Z0-9-]{8,}$/i.test(orderId)||!Number.isFinite(amount)||amount<1||amount>100000||!/^[0-9]{10}$/.test(mobile))
        return json({error:"Invalid checkout amount, order ID, or customer mobile"},400);
      if(!payload||payload.payment_method!=="ONLINE"||!Array.isArray(payload.items)||payload.items.length<1||payload.items.length>40||!payload.customer||!payload.fees)
        return json({error:"Invalid checkout payload"},400);
      const customerName=String(payload.customer.name||"").trim();
      const customerPhone=String(payload.customer.phone||"").replace(/\D/g,"").slice(-10);
      const customerAddress=String(payload.customer.address||"").trim();
      const customerPincode=String(payload.customer.pincode||"").trim();
      if(!customerName||customerPhone!==mobile||customerAddress.length<8||!/^[1-9][0-9]{5}$/.test(customerPincode))
        return json({error:"Customer details are incomplete"},400);
      if(payload.items.some((x:any)=>!x||!String(x.id||"").trim()||!Number.isInteger(Number(x.qty))||Number(x.qty)<1))
        return json({error:"Invalid cart item list"},400);
      if(payload.patient && typeof payload.patient==="object" && String(payload.patient.id||"").trim()) {
        const patientId=String(payload.patient.id).trim();
        const {data:patient,error:patientError}=await userClient.from("patients").select("id,name").eq("id",patientId).eq("user_id",user.id).maybeSingle();
        if(patientError || !patient) return json({error:"The selected patient does not belong to this account. Please select the patient again."},403);
        payload.patient={id:String(patient.id),name:String(patient.name||"")};
      } else {
        payload.patient=null;
      }
      const draftId="MFD-"+crypto.randomUUID();
      const {data:draft,error}=await admin.from("gateway_payment_drafts").insert({
        id:draftId,user_id:user.id,order_id:orderId,amount:Number(amount.toFixed(2)),mobile,
        status:"created",expires_at:new Date(Date.now()+10*60*1000).toISOString(),checkout_payload:payload
      }).select("id,order_id,amount,expires_at").single();
      if(error||!draft) {
        console.error("FamGateway draft insert failed",error?.message||"no row");
        return json({error:"Could not initialize secure payment draft"},500);
      }
      return json({draft_id:draft.id,order_id:draft.order_id,amount:draft.amount,expires_at:draft.expires_at,status:"created"});
    }

    if(action==="create") {
      const draftId=String(body.draft_id||""); if(!draftId)return json({error:"draft_id required"},400);
      const {data:draft,error}=await admin.from("gateway_payment_drafts").select("*").eq("id",draftId).eq("user_id",user.id).single();
      if(error||!draft)return json({error:"Payment draft not found"},404);
      if(new Date(draft.expires_at).getTime()<Date.now())return json({error:"Payment draft expired"},409);
      if(draft.status==="gateway_opened"&&draft.payment_url&&draft.gateway_order_id&&Number(draft.gateway_amount)>0&&draft.upi_intent&&draft.qr_url)return json({payment_url:draft.payment_url,upi_intent:draft.upi_intent,qr_url:draft.qr_url,amount:draft.gateway_amount,order_id:draft.order_id,gateway_order_id:draft.gateway_order_id,reused:true});
      if(draft.status==="gateway_opened"&&!draft.payment_url)return json({status:"processing",order_id:draft.order_id,notice:"Checkout creation is already processing. Do not pay again; check status."},202);
      if(draft.status!=="created")return json({error:"Draft is not ready for checkout; do not create another payment"},409);
      const apiKey=env("FAMGATEWAY_API_KEY");
      const customer=draft.checkout_payload?.customer||{};
      const {data:claimed,error:claimError}=await admin.from("gateway_payment_drafts").update({status:"gateway_opened",checkout_started_at:new Date().toISOString()}).eq("id",draftId).eq("user_id",user.id).eq("status","created").select("*").single();
      if(claimError||!claimed)return json({error:"Checkout already started. Check payment status before retrying."},409);
      const payload={
        amount:Number(Number(claimed.amount).toFixed(2)),
        customer_name:String(customer.name||"MediFinder India Customer").slice(0,120),
        customer_phone:String(customer.phone||claimed.mobile||"").replace(/\D/g,"").slice(-10),
        customer_email:String(user.email||"").slice(0,180),
        redirect_url:callbackUrl(draftId),
        webhook_url:baseUrl+"?action=webhook"
      };
      const response=await fetch("https://famgateway.in/api/create-order",{method:"POST",headers:{"Content-Type":"application/json","X-Api-Key":apiKey,"Accept":"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)}).catch(()=>null);
      if(!response)return json({error:"FamGateway request timed out. Do not pay again; check payment status before retrying."},202);
      const raw=await response.text(); let result:any={}; try{result=JSON.parse(raw);}catch{}
      const data=result?.data&&typeof result.data==="object"?result.data:result;
      const gatewayId=String(data?.order_id||"");
      const amount=Number(data?.payable_amount??data?.amount);
      let checkout:URL|null=null,qr:URL|null=null,upiIntent=""; try{checkout=new URL(String(data?.checkout_url||""));}catch{} try{qr=new URL(String(data?.qr_url||""));}catch{} upiIntent=String(data?.upi_intent||""); let validUpi=false; try{const u=new URL(upiIntent);validUpi=u.protocol==="upi:"&&u.hostname==="pay"&&!!u.searchParams.get("pa")&&!!u.searchParams.get("am");}catch{}
      if(!response.ok||String(result?.status||"").toLowerCase()!=="success"||!gatewayId||!Number.isFinite(amount)||Math.abs(amount-Number(claimed.amount))>=0.01||!checkout||checkout.protocol!=="https:"||checkout.hostname!=="famgateway.in"||checkout.pathname!=="/pay.php"||!qr||qr.protocol!=="https:"||qr.hostname!=="famgateway.in"||!validUpi) {
        console.warn("FamGateway create-order rejected",{http_status:response.status,status:result?.status,message:String(result?.message||result?.error||"").slice(0,160),order_id_present:!!gatewayId,checkout_host:checkout?.hostname||null,checkout_path:checkout?.pathname||null});
        if(response.status>=400&&response.status<500&&!gatewayId&&!checkout) await admin.from("gateway_payment_drafts").update({status:"failed"}).eq("id",draftId).eq("status","gateway_opened").is("gateway_order_id",null);
        return json({error:"FamGateway did not issue a valid checkout link (HTTP "+response.status+"). Do not pay this draft."},502);
      }
      const {data:saved,error:saveError}=await admin.from("gateway_payment_drafts").update({gateway_order_id:gatewayId,gateway_amount:Number(amount.toFixed(2)),payment_url:checkout.toString(),upi_intent:upiIntent,qr_url:qr.toString()}).eq("id",draftId).eq("user_id",user.id).eq("status","gateway_opened").select("id").maybeSingle();
      if(saveError||!saved)return json({error:"FamGateway session may exist but could not be saved. Do not pay again; contact support for reconciliation."},202);
      return json({payment_url:checkout.toString(),upi_intent:upiIntent,qr_url:qr.toString(),gateway_order_id:gatewayId,order_id:claimed.order_id,amount:Number(amount.toFixed(2)),status:"gateway_opened"});
    }

    if(action==="status") {
      const draftId=String(body.draft_id||"");if(!draftId)return json({error:"draft_id required"},400);
      const {data:draft,error}=await admin.from("gateway_payment_drafts").select("id,user_id,order_id,status,amount,gateway_amount,gateway_order_id,utr,expires_at").eq("id",draftId).eq("user_id",user.id).single();
      if(error||!draft)return json({error:"Payment draft not found"},404);
      if(draft.status==="finalized")return json({status:"finalized",order_id:draft.order_id,amount:draft.gateway_amount});
      if(draft.status==="verified"){const {data,error:finalError}=await admin.rpc("finalize_gateway_draft",{p_draft_id:draft.id});if(finalError)return json({status:"verified",order_id:draft.order_id,notice:"Payment verified; order confirmation is processing."},202);return json({status:"finalized",order_id:draft.order_id,finalization:data});}
      if(draft.status==="created")return json({status:"pending",notice:"Checkout session is still being created. Retry shortly; do not pay again."},202);
      if(draft.status==="failed")return json({status:"failed",notice:"FamGateway payment session expired or failed. Create a fresh checkout to try again."},200);
      if(draft.status!=="gateway_opened")return json({status:draft.status||"pending"},409);
      if(!draft.gateway_order_id)return json({status:"pending",notice:"FamGateway checkout session is still being saved. Retry status shortly; do not pay again."},202);
      const result=await reconcile(admin,draft);
      if(result.status==="pending")return json({status:"pending",notice:"Waiting for FamGateway bank verification. Do not pay again."},202);
      return json(result,result.status==="verified"?202:200);
    }
    return json({error:"Unknown action"},400);
  } catch(e) { return json({error:e instanceof Error?e.message:"Request failed"},400); }
});