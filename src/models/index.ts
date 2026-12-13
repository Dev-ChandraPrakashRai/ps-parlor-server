import mongoose,{Schema,model,Types} from 'mongoose';
const req={type:String,required:true};
export const User=model('User',new Schema({name:req,phone:{type:String,required:true,unique:true,index:true},email:{type:String,sparse:true,unique:true,index:true},googleId:{type:String,sparse:true,unique:true,index:true},age:Number,phoneSet:{type:Boolean,default:false},passwordHash:req,avatar:String,role:{type:String,enum:['customer','admin','staff'],default:'customer'},status:{type:String,enum:['active','blocked'],default:'active'},refreshTokenHash:String,pushToken:String},{timestamps:true}));
// Payment engine config (see PAYMENT-ENGINE.md). Default manual_qr: the
// recipient VPA is a personal Navi UPI id, NOT merchant-onboarded, so UPI
// intent links are blocked by payer-app risk policy — QR scan + manual UTR
// claim + admin verification is the supported flow. merchant_intent may only
// be enabled with a verified merchant configuration from a provider/bank.
// Legacy upiId/upiName stay as fallback + mirror of recipientVpa/registeredName.
const paymentConfigSchema=new Schema({
  paymentMode:{type:String,enum:['manual_qr','merchant_intent'],default:'manual_qr'},
  recipientVpa:String,
  registeredName:String,
  merchantQrAsset:String, // data URL (png/jpeg/svg), admin-uploaded static QR
  merchantQrMime:String,
  merchantIntentEnabled:{type:Boolean,default:false},
  providerName:String,
  verifiedMerchantConfiguration:{type:Boolean,default:false},
  // Optional authorized gateway (Paytm PG / Razorpay) — band default, keys
  // onboarding ke baad hi. Secret encrypted + select:false, frontend me kabhi nahi.
  gatewayProvider:{type:String,enum:['none','paytm','razorpay'],default:'none'},
  gatewayEnabled:{type:Boolean,default:false},
  gatewayMode:{type:String,enum:['test','live'],default:'test'},
  gatewayMerchantId:String,
  gatewayKeyId:String,
  gatewaySecretEnc:{type:String,select:false},
  updatedAt:Date,
},{_id:false});
export const Parlor=model('Parlor',new Schema({name:req,description:String,images:[String],address:req,city:String,lat:{type:Number,required:true},lng:{type:Number,required:true},phone:String,openTime:{type:String,default:'10:00'},closeTime:{type:String,default:'23:00'},facilities:[String],rules:[String],cancellationPolicy:{type:String,default:'Free cancellation up to 2 hours before start. 50% fee inside 2 hours.'},cancelFreeHours:{type:Number,default:2},payAtParlor:{type:Boolean,default:true},walkinCode:{type:String,select:false},upiId:String,upiName:String,paymentConfig:{type:paymentConfigSchema,default:()=>({})},wheelRate:{type:Number,default:150},gta6Rate:{type:Number,default:200},bookingHorizonDays:{type:Number,default:30},slotMinutes:{type:Number,default:60},status:{type:String,enum:['active','inactive','maintenance','hidden'],default:'active'},rating:{type:Number,default:4.8}},{timestamps:true}));
Parlor.schema.index({lat:1,lng:1});
export const ConsoleType=model('ConsoleType',new Schema({name:req,slug:{type:String,unique:true},description:String,image:String,pricePerHour:{type:Number,required:true},features:[String],status:{type:String,default:'active'}},{timestamps:true}));
export const GamingStation=model('GamingStation',new Schema({parlorId:{type:Types.ObjectId,ref:'Parlor',required:true,index:true},name:req,consoleTypeId:{type:Types.ObjectId,ref:'ConsoleType',required:true},displaySpec:String,features:[String],image:String,capacity:{type:Number,default:4},controllers:{type:Number,default:2},equipment:[String],maintenance:{type:Boolean,default:false},status:{type:String,enum:['active','inactive','maintenance','hidden'],default:'active'}},{timestamps:true}));
export const Game=model('Game',new Schema({title:req,description:String,cover:String,genre:String,consoleSlugs:[String],multiplayer:String,minPlayers:{type:Number,default:1},maxPlayers:{type:Number,default:4},featured:{type:Boolean,default:false},status:{type:String,default:'active'}},{timestamps:true}));
export const BookingHold=model('BookingHold',new Schema({userId:{type:Types.ObjectId,ref:'User',required:true},stationId:{type:Types.ObjectId,ref:'GamingStation',required:true,index:true},parlorId:{type:Types.ObjectId,ref:'Parlor'},date:{type:String,required:true,index:true},startMin:{type:Number,required:true},endMin:{type:Number,required:true},expiresAt:{type:Date,required:true,index:true},experienceId:{type:Types.ObjectId,ref:'GamingExperience'},experienceSlug:String,experienceName:String,experienceNameSnapshot:String,playerCount:{type:Number,default:1},gameIds:[{type:Types.ObjectId,ref:'Game'}],pricePerHourPerPersonPaise:Number,durationHours:Number,subtotalPaise:Number,discountPaise:{type:Number,default:0},totalPaise:Number,couponCode:String,status:{type:String,enum:['active','converted','expired','released'],default:'active'}},{timestamps:true}));
BookingHold.schema.index({stationId:1,date:1,startMin:1,endMin:1});
export const Booking=model('Booking',new Schema({code:{type:String,unique:true,index:true},userId:{type:Types.ObjectId,ref:'User',required:true,index:true},parlorId:{type:Types.ObjectId,ref:'Parlor',required:true},stationId:{type:Types.ObjectId,ref:'GamingStation',required:true},consoleTypeId:{type:Types.ObjectId,ref:'ConsoleType'},date:req,start:req,end:req,startMin:Number,endMin:Number,durationHours:Number,gameIds:[{type:Types.ObjectId,ref:'Game'}],source:{type:String,enum:['app','walkin','web'],default:'app'},paymentMethod:String,experienceId:{type:Types.ObjectId,ref:'GamingExperience'},experienceSlug:String,experienceName:String,experienceNameSnapshot:String,playerCount:{type:Number,default:1},pricePerHourPerPersonPaise:Number,subtotalPaise:Number,discountPaise:Number,totalPaise:Number,idempotencyKey:{type:String,unique:true,sparse:true,index:true},subtotal:Number,tax:Number,discount:Number,total:Number,couponCode:String,paymentStatus:{type:String,enum:['pending','paid','pay_at_parlor','upi_pending','failed','refunded','refund_pending'],default:'pending'},status:{type:String,enum:['pending','confirmed','checked_in','completed','cancelled','expired','payment_failed'],default:'pending'},qrToken:{type:String,unique:true,index:true},version:{type:Number,default:1},checkedInAt:Date,actualEndAt:Date,extraDue:{type:Number,default:0},extensions:[{extraHours:Number,extraCharge:Number,at:Date}],paymentReference:String,paymentClaimedAt:Date,cancel:{reason:String,fee:Number,refundAmount:Number,refundStatus:String,at:Date},rescheduleHistory:[{fromDate:String,toDate:String,fromStart:String,toStart:String,at:Date}]},{timestamps:true}));
Booking.schema.index({stationId:1,date:1,startMin:1,endMin:1});
export const Payment=model('Payment',new Schema({bookingId:{type:Types.ObjectId,ref:'Booking',index:true},userId:{type:Types.ObjectId,ref:'User'},provider:{type:String,default:'razorpay'},providerOrderId:String,providerPaymentId:String,amount:Number,currency:{type:String,default:'INR'},status:{type:String,enum:['created','paid','failed','pending'],default:'created'},method:String,kind:{type:String,enum:['collection','refund'],default:'collection'},channel:String,transactionReference:{type:String,index:true},occurredAt:Date,idempotencyKey:String,meta:Object},{timestamps:true}));
// One UPI payment attempt per booking payment window (10 min). Amount and
// recipient are snapshotted at creation so a later admin config change never
// reprices or redirects an in-flight payment. Lifecycle:
// awaiting_payment -> verification_pending (UTR claimed) -> verified|rejected
// awaiting_payment -> expired (window passed, slot released)
// late claim after expiry -> reconciliation_required -> verified|refunded|rejected
// Gateway/evidence snapshot attached by the YouPI adapter + webhook layer.
// Evidence only: gateway state never marks a booking paid by itself.
const gatewayEvidenceSchema=new Schema({
  event:String,utr:String,verificationTag:String,verificationLevel:Number,
  settlementState:String,observedAt:Date,
},{_id:false});
export const PaymentAttempt=model('PaymentAttempt',new Schema({
  bookingId:{type:Types.ObjectId,ref:'Booking',required:true,index:true},
  customerId:{type:Types.ObjectId,ref:'User',required:true,index:true},
  amountPaise:{type:Number,required:true},
  recipientVpaSnapshot:String,
  recipientNameSnapshot:String,
  paymentMode:{type:String,enum:['manual_qr','merchant_intent'],default:'manual_qr'},
  transactionReference:{type:String,index:true,sparse:true},
  providerTransactionId:String,
  status:{type:String,enum:['awaiting_payment','verification_pending','verified','rejected','expired','reconciliation_required','refunded'],default:'awaiting_payment',index:true},
  expiresAt:{type:Date,index:true},
  claimedAt:Date,
  verifiedAt:Date,
  verifiedBy:String,
  rejectionReason:String,
  // ── provider adapter layer (manual_upi default; youpi when enabled) ──
  paymentProvider:{type:String,enum:['manual_upi','youpi'],default:'manual_upi'},
  merchantId:{type:String,index:true,sparse:true},
  gatewayPaymentId:{type:String,unique:true,sparse:true,index:true},
  gatewayOrderId:{type:String,unique:true,sparse:true,index:true},
  gatewayCheckoutUrl:String,
  currency:{type:String,default:'INR'},
  paymentMethod:{type:String,enum:['MANUAL_UPI','UPI','COD','CASH_COUNTER','CARD_COUNTER'],default:'MANUAL_UPI'},
  gatewayStatus:String,
  gatewayUpdatedAt:Date,
  gatewayEvidence:{type:gatewayEvidenceSchema,default:undefined},
  verificationStatus:{type:String,enum:['unverified','evidence_observed','verification_pending','verified','rejected'],default:'unverified',index:true},
  reconciliationStatus:{type:String,enum:['none','pending','required','reconciled'],default:'none',index:true},
  failureReason:String,
  idempotencyKey:{type:String,unique:true,sparse:true,index:true},
},{timestamps:true}));
PaymentAttempt.schema.index({bookingId:1,createdAt:-1});
// One verified UTR per receiving VPA: the same bank reference cannot verify
// two attempts paid to the same recipient. Partial so unverified claims and
// attempts without a UTR/recipient never collide.
PaymentAttempt.schema.index(
  {recipientVpaSnapshot:1,transactionReference:1},
  {unique:true,name:'verified_utr_per_recipient',
   partialFilterExpression:{status:'verified',
     transactionReference:{$type:'string'},
     recipientVpaSnapshot:{$type:'string'}}});
// Inbound gateway webhook deliveries, persisted for dedupe/replay safety.
// payloadHash binds a deliveryId to one exact body: same id + different hash
// is rejected, same id + same hash after processing is a duplicate ack.
export const WebhookEvent=model('WebhookEvent',new Schema({
  provider:{type:String,default:'youpi',index:true},
  deliveryId:{type:String,required:true,unique:true,index:true},
  event:{type:String,required:true,index:true},
  payloadHash:{type:String,required:true},
  merchantId:String,
  gatewayPaymentId:{type:String,index:true,sparse:true},
  gatewayOrderId:{type:String,index:true,sparse:true},
  attemptId:{type:Types.ObjectId,ref:'PaymentAttempt',index:true,sparse:true},
  amountPaise:Number,
  currency:String,
  status:{type:String,enum:['received','processed','rejected','ignored'],default:'received',index:true},
  reason:String,
  processedAt:Date,
},{timestamps:true}));
export const AdminSession=model('AdminSession',new Schema({tokenHash:{type:String,unique:true,index:true},csrfHash:String,credentialVersion:Number,expiresAt:{type:Date,index:true},idleExpiresAt:Date,lastActivityAt:Date},{timestamps:true}));
export const Coupon=model('Coupon',new Schema({kind:{type:String,enum:['coupon','offer'],default:'coupon'},code:{type:String,unique:true,uppercase:true},type:{type:String,enum:['percent','flat']},value:Number,minAmount:{type:Number,default:0},maxDiscount:Number,startsAt:Date,endsAt:Date,totalLimit:Number,perUserLimit:{type:Number,default:1},usedCount:{type:Number,default:0},usedBy:[{type:Types.ObjectId,ref:'User'}],active:{type:Boolean,default:true},title:String,description:String},{timestamps:true}));
export const Notification=model('Notification',new Schema({userId:{type:Types.ObjectId,ref:'User',required:true,index:true},type:String,title:req,body:req,bookingId:{type:Types.ObjectId,ref:'Booking'},read:{type:Boolean,default:false}},{timestamps:true}));
export const Otp=model('Otp',new Schema({phone:{type:String,index:true},email:{type:String,index:true},codeHash:String,expiresAt:Date,purpose:String},{timestamps:true}));

export const GamingExperience=model('GamingExperience',new Schema({name:req,slug:{type:String,required:true,unique:true,index:true},description:String,imageUrl:String,pricePerHourPerPersonPaise:{type:Number,required:true},compatibleStationIds:[{type:Types.ObjectId,ref:'GamingStation'}],compatibleGameIds:[{type:Types.ObjectId,ref:'Game'}],minPlayers:{type:Number,default:1},maxPlayers:{type:Number,default:4},status:{type:String,enum:['active','coming_soon','maintenance','hidden','inactive'],default:'active'},isActive:{type:Boolean,default:true},sortOrder:{type:Number,default:0},consoleSlug:{type:String,enum:['ps4','ps5','any'],default:'any'},custom:{type:Boolean,default:false}},{timestamps:true}));

// Web Push (admin PWA notifications). VAPID keys are auto-generated once and
// persisted here (PushConfig singleton) so subscriptions survive restarts /
// redeploys; privateKey is select:false so it never leaks via a stray query.
export const PushConfig=model('PushConfig',new Schema({key:{type:String,unique:true,index:true,default:'vapid'},publicKey:req,privateKey:{type:String,required:true,select:false}},{timestamps:true}));
export const PushSubscription=model('PushSubscription',new Schema({endpoint:{type:String,required:true,unique:true,index:true},keys:{p256dh:req,auth:req},deviceId:String,lastSeenAt:Date},{timestamps:true}));
