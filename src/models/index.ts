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
  merchantQrAsset:String,
  merchantMcc:String, // genuine 4-digit mc from merchant QR only; personal QR = unset // data URL (png/jpeg/svg), admin-uploaded static QR
  merchantQrMime:String,
  merchantIntentEnabled:{type:Boolean,default:false},
  providerName:String,
  verifiedMerchantConfiguration:{type:Boolean,default:false},
  // Optional authorized gateway (Paytm PG / Razorpay) — band default, keys
  // onboarding ke baad hi. Secret encrypted + select:false, frontend me kabhi nahi.
  gatewayProvider:{type:String,enum:['none','paytm','razorpay','jadupe'],default:'none'},
  gatewayEnabled:{type:Boolean,default:false},
  gatewayMode:{type:String,enum:['test','live'],default:'test'},
  gatewayMerchantId:String,
  gatewayKeyId:String,
  gatewaySecretEnc:{type:String,select:false},
  gatewayWebhookSecretEnc:{type:String,select:false},
  autoConfirmMode:{type:String,enum:['BOTH_SIDES','OBSERVER_ONLY','MANUAL_ONLY'],default:'BOTH_SIDES'},
  updatedAt:Date,
},{_id:false});
export const Parlor=model('Parlor',new Schema({name:req,description:String,images:[String],address:req,city:String,lat:{type:Number,required:true},lng:{type:Number,required:true},phone:String,openTime:{type:String,default:'10:00'},closeTime:{type:String,default:'22:00'},closures:{type:[{date:String,startMin:Number,endMin:Number,fullDay:{type:Boolean,default:false},reason:String,createdAt:{type:Date,default:Date.now}}],default:[]},facilities:[String],rules:[String],cancellationPolicy:{type:String,default:'Free cancellation up to 2 hours before start. 50% fee inside 2 hours.'},cancelFreeHours:{type:Number,default:2},payAtParlor:{type:Boolean,default:true},walkinCode:{type:String,select:false},upiId:String,upiName:String,reviewUrl:{type:String,default:''},paymentConfig:{type:paymentConfigSchema,default:()=>({})},wheelRate:{type:Number,default:150},gta6Rate:{type:Number,default:200},bookingHorizonDays:{type:Number,default:30},slotMinutes:{type:Number,default:60},turnaroundBufferMinutes:{type:Number,default:0},noShowGraceMinutes:{type:Number,default:15},status:{type:String,enum:['active','inactive','maintenance','hidden'],default:'active'},rating:{type:Number,default:4.8}},{timestamps:true}));
Parlor.schema.index({lat:1,lng:1});
export const ConsoleType=model('ConsoleType',new Schema({name:req,slug:{type:String,unique:true},description:String,image:String,pricePerHour:{type:Number,required:true},features:[String],status:{type:String,default:'active'}},{timestamps:true}));
export const GamingStation=model('GamingStation',new Schema({parlorId:{type:Types.ObjectId,ref:'Parlor',required:true,index:true},name:req,consoleTypeId:{type:Types.ObjectId,ref:'ConsoleType',required:true},displaySpec:String,features:[String],image:String,capacity:{type:Number,default:4},controllers:{type:Number,default:2},equipment:[String],maintenance:{type:Boolean,default:false},status:{type:String,enum:['active','inactive','maintenance','hidden'],default:'active'},schedulingVersion:{type:Number,default:0}},{timestamps:true}));
// Game price model (2026-12-22): pricePerHour is the EXTRA per hour per
// person over the console rate (0/unset = included in console rate).
// e.g. GTA VI on PS5: console 120 + game extra 30 = 150/hr/person.
// status: active (bookable) | coming_soon (shown, not bookable) | hidden.
// consoleSlugs: which console select the game belongs to ('ps4'|'ps5'|'wheel').
export const Game=model('Game',new Schema({title:req,slug:String,description:String,cover:String,genre:String,consoleSlugs:[String],pricePerHour:{type:Number,default:0},players:{type:Number,default:1,min:1,max:4},multiplayer:String,minPlayers:{type:Number,default:1},maxPlayers:{type:Number,default:4},featured:{type:Boolean,default:false},status:{type:String,default:'active'}},{timestamps:true}));
export const BookingHold=model('BookingHold',new Schema({userId:{type:Types.ObjectId,ref:'User',required:true},stationId:{type:Types.ObjectId,ref:'GamingStation',required:true,index:true},parlorId:{type:Types.ObjectId,ref:'Parlor'},date:{type:String,required:true,index:true},startMin:{type:Number,required:true},endMin:{type:Number,required:true},expiresAt:{type:Date,required:true,index:true},experienceId:{type:Types.ObjectId,ref:'GamingExperience'},experienceSlug:String,experienceName:String,experienceNameSnapshot:String,playerCount:{type:Number,default:1},gameIds:[{type:Types.ObjectId,ref:'Game'}],gameNameSnapshot:String,consoleRatePaise:Number,gameRatePaise:Number,pricePerHourPerPersonPaise:Number,durationHours:Number,subtotalPaise:Number,discountPaise:{type:Number,default:0},totalPaise:Number,couponCode:String,scheduledStartAt:Date,scheduledEndAt:Date,durationMinutes:Number,startMode:{type:String,enum:['SCHEDULED','START_NOW'],default:'SCHEDULED'},status:{type:String,enum:['active','converted','expired','released'],default:'active'}},{timestamps:true}));
BookingHold.schema.index({stationId:1,date:1,startMin:1,endMin:1});
export const Booking=model('Booking',new Schema({code:{type:String,unique:true,index:true},userId:{type:Types.ObjectId,ref:'User',required:true,index:true},parlorId:{type:Types.ObjectId,ref:'Parlor',required:true},stationId:{type:Types.ObjectId,ref:'GamingStation',required:true},consoleTypeId:{type:Types.ObjectId,ref:'ConsoleType'},date:req,start:req,end:req,startMin:Number,endMin:Number,durationHours:Number,gameIds:[{type:Types.ObjectId,ref:'Game'}],source:{type:String,enum:['app','walkin','web'],default:'app'},paymentMethod:String,experienceId:{type:Types.ObjectId,ref:'GamingExperience'},experienceSlug:String,experienceName:String,experienceNameSnapshot:String,playerCount:{type:Number,default:1},gameNameSnapshot:String,consoleRatePaise:Number,gameRatePaise:Number,pricePerHourPerPersonPaise:Number,subtotalPaise:Number,discountPaise:Number,totalPaise:Number,idempotencyKey:{type:String,unique:true,sparse:true,index:true},subtotal:Number,tax:Number,discount:Number,total:Number,couponCode:String,paymentStatus:{type:String,enum:['pending','paid','pay_at_parlor','upi_pending','failed','refunded','refund_pending'],default:'pending'},status:{type:String,enum:['pending','confirmed','checked_in','completed','cancelled','expired','payment_failed'],default:'pending'},qrToken:{type:String,unique:true,index:true},version:{type:Number,default:1},checkedInAt:Date,actualStartAt:Date,actualEndAt:Date,releasedAt:Date,scheduledStartAt:Date,scheduledEndAt:Date,durationMinutes:Number,startMode:{type:String,enum:['SCHEDULED','START_NOW'],default:'SCHEDULED'},extraDue:{type:Number,default:0},extensions:[{extraHours:Number,extraCharge:Number,at:Date,originalEndMin:Number,newEndMin:Number,minutes:Number,actor:String,idempotencyKey:String}],paymentReference:String,paymentClaimedAt:Date,paymentEvidenceDetectedAt:Date,paymentEvidenceObservationId:{type:Types.ObjectId,ref:'PaymentObservation'},paymentEvidenceStatus:String,userUtrLast4:String,autoConfirmedBy:String,cancel:{reason:String,fee:Number,refundAmount:Number,refundStatus:String,at:Date},rescheduleHistory:[{fromDate:String,toDate:String,fromStart:String,toStart:String,at:Date}]},{timestamps:true}));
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
  amountPaise:{type:Number,required:true}, // payable (base + unique paise offset)
  baseAmountPaise:Number,uniqueOffsetPaise:{type:Number,default:0},userUtrLast4:String,autoConfirmedBy:String,
  recipientVpaSnapshot:String,
  receivingAccountId:String, // logical observer account, e.g. 'navi'
  evidenceDetectedAt:Date,
  evidenceObservationId:{type:Types.ObjectId,ref:'PaymentObservation'},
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
  paymentProvider:{type:String,enum:['manual_upi','youpi','razorpay','jadupe'],default:'manual_upi'},
  merchantId:{type:String,index:true,sparse:true},
  gatewayPaymentId:{type:String,unique:true,sparse:true,index:true},
  gatewayOrderId:{type:String,unique:true,sparse:true,index:true},
  gatewayCheckoutUrl:String,
  currency:{type:String,default:'INR'},
  paymentMethod:{type:String,enum:['MANUAL_UPI','UPI','COD','CASH_COUNTER','CARD_COUNTER','RAZORPAY','JADUPE'],default:'MANUAL_UPI'},
  gatewayStatus:String,
  gatewayUpdatedAt:Date,
  gatewayEvidence:{type:gatewayEvidenceSchema,default:undefined},
  verificationStatus:{type:String,enum:['unverified','evidence_observed','verification_pending','verified','rejected'],default:'unverified',index:true},
  reconciliationStatus:{type:String,enum:['none','pending','required','reconciled'],default:'none',index:true},
  failureReason:String,
  idempotencyKey:{type:String,unique:true,sparse:true,index:true},
  // ── NOVYX PAY V3.0 spec fields (purane fields ke saath mirror) ──
  merchantOrderId:{type:String,index:true,sparse:true}, // booking code
  providerOrderId:{type:String,index:true,sparse:true}, // JaduPe txn id
  providerPaymentId:{type:String,index:true,sparse:true},
  expectedAmountPaise:Number,
  receivedAmountPaise:Number,
  selectedPaymentMethod:String, // phonepe/gpay/paytm/bhim/navi/amazonpay/cred/whatsapp/other/qr
  providerStatus:String, // provider ka raw status, jaisa API ne diya
  holdExpiresAt:Date,
  specStatus:{type:String,enum:['CREATED','AWAITING_PAYMENT','PAYMENT_INITIATED','VERIFICATION_PENDING','VERIFIED','FAILED','EXPIRED','RECONCILIATION_REQUIRED','REFUNDED'],default:'CREATED',index:true},
},{timestamps:true}));
PaymentAttempt.schema.index({bookingId:1,createdAt:-1});
PaymentAttempt.schema.index({baseAmountPaise:1,status:1,uniqueOffsetPaise:1});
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

// ── NOVYX Navi Connect (observer evidence) ──────────────────────────────────
// An observer device (admin-paired Android phone watching the receiving
// account's credit alerts) may ONLY submit evidence. Evidence never marks a
// booking paid: matching attaches it to a PaymentAttempt/Booking for admin
// verification (existing verifyPayment), exactly like a UTR claim.
// receivingAccountId is the LOGICAL account label ('navi' default); the exact
// VPA credited travels as receivingAccount when the alert carries it.
export const CONNECT_MATCH_STATUSES=['POSSIBLE_MATCH','EVIDENCE_MATCHED','AMBIGUOUS','UNMATCHED','DUPLICATE_EVIDENCE','REVIEW_REQUIRED'] as const;
export const ObserverDevice=model('ObserverDevice',new Schema({
  deviceId:{type:String,required:true,unique:true,index:true},
  name:String,platform:String,appVersion:String,
  publicKeyPem:{type:String,required:true},
  publicKeyJwk:Object,
  keyFingerprint:{type:String,index:true},
  receivingAccountId:{type:String,default:'navi',index:true},
  scopes:{type:[String],default:['evidence:write','heartbeat']},
  status:{type:String,enum:['active','revoked'],default:'active',index:true},
  pairedAt:Date,lastSeenAt:Date,lastHeartbeatAt:Date,lastEvidenceAt:Date,
  health:Object, // last heartbeat payload (battery, notification access, ...)
  revokedAt:Date,revokedBy:String,
},{timestamps:true}));
// Pairing codes: only the SHA-256 hash is stored; 2-minute, single-use
// (consumed atomically via findOneAndUpdate on usedAt:null). TTL cleans up.
export const ConnectPairingCode=model('ConnectPairingCode',new Schema({
  codeHash:{type:String,required:true,unique:true,index:true},
  receivingAccountId:{type:String,default:'navi'},
  label:String,createdBy:String,
  expiresAt:{type:Date,required:true,index:{expireAfterSeconds:0}},
  usedAt:Date,usedByDeviceId:String,
},{timestamps:true}));
// Signed-request replay store: one row per (device, nonce) seen inside the
// timestamp window; TTL expiry after the window makes reuse impossible while
// the timestamp would still be accepted.
export const DeviceNonce=model('DeviceNonce',new Schema({
  deviceId:{type:String,required:true,index:true},
  nonce:{type:String,required:true},
  expiresAt:{type:Date,required:true,index:{expireAfterSeconds:0}},
},{timestamps:true}));
DeviceNonce.schema.index({deviceId:1,nonce:1},{unique:true,name:'device_nonce_unique'});
// Server challenges issued to a signed device; stored hashed, single-use.
export const ConnectChallenge=model('ConnectChallenge',new Schema({
  deviceId:{type:String,required:true,index:true},
  challengeHash:{type:String,required:true},
  expiresAt:{type:Date,required:true,index:{expireAfterSeconds:0}},
  usedAt:Date,
},{timestamps:true}));
export const PaymentObservation=model('PaymentObservation',new Schema({
  eventId:{type:String,required:true,unique:true,index:true},
  deviceId:{type:String,index:true}, // null for statement imports
  source:{type:String,default:'notification'}, // notification|sms|email|statement|manual OR app key (navi/paytm/phonepe/gpay/bhim/amazonpay/whatsapp)
  sourceApp:String, // explicit payment-app key from observer v1.1.0+ (backward compatible)
  receivingAccountId:{type:String,default:'navi',index:true},
  receivingAccount:String, // exact VPA/account credited, when known
  amountPaise:{type:Number,required:true,index:true},
  currency:{type:String,default:'INR'},
  reference:{type:String,index:true,sparse:true}, // UTR / bank reference, normalized
  payerName:String,payerVpa:String,
  observedAt:{type:Date,required:true,index:true},
  receivedAt:{type:Date,default:Date.now},
  appPackage:String,rawText:String,rawTextHash:String,
  payloadHash:String,
  matchStatus:{type:String,enum:CONNECT_MATCH_STATUSES,default:'UNMATCHED',index:true},
  matchedAttemptId:{type:Types.ObjectId,ref:'PaymentAttempt',index:true,sparse:true},
  matchedBookingId:{type:Types.ObjectId,ref:'Booking',index:true,sparse:true},
  candidateAttemptIds:[{type:Types.ObjectId,ref:'PaymentAttempt'}],
  candidateBookingIds:[{type:Types.ObjectId,ref:'Booking'}],
  reasons:[String],
  duplicateOf:{type:Types.ObjectId,ref:'PaymentObservation'},consumedAt:Date,autoConfirmedBookingCode:String,
  statementRecordId:{type:Types.ObjectId,ref:'BankStatementRecord'},
},{timestamps:true}));
PaymentObservation.schema.index({receivingAccountId:1,amountPaise:1,observedAt:-1});
PaymentObservation.schema.index({reference:1,amountPaise:1});
// One reconciliation case per observation that needs a human (or matched and
// awaits admin verification). matchStatus mirrors the observation; case
// status is the workflow state.
export const PaymentReconciliationCase=model('PaymentReconciliationCase',new Schema({
  observationId:{type:Types.ObjectId,ref:'PaymentObservation',required:true,unique:true,index:true},
  matchStatus:{type:String,enum:CONNECT_MATCH_STATUSES,index:true},
  status:{type:String,enum:['OPEN','RESOLVED','DISMISSED'],default:'OPEN',index:true},
  receivingAccountId:{type:String,default:'navi'},
  amountPaise:Number,reference:String,
  candidateAttemptIds:[{type:Types.ObjectId,ref:'PaymentAttempt'}],
  candidateBookingIds:[{type:Types.ObjectId,ref:'Booking'}],
  selectedAttemptId:{type:Types.ObjectId,ref:'PaymentAttempt'},
  selectedBookingId:{type:Types.ObjectId,ref:'Booking'},
  resolution:String,note:String,resolvedBy:String,resolvedAt:Date,
  alertedAt:Date,
},{timestamps:true}));
export const BankStatementRecord=model('BankStatementRecord',new Schema({
  importBatchId:{type:String,index:true},
  receivingAccountId:{type:String,default:'navi',index:true},
  rowHash:{type:String,required:true,unique:true,index:true},
  observedAt:{type:Date,index:true},
  amountPaise:Number, // signed: credit positive, debit negative
  direction:{type:String,enum:['credit','debit'],index:true},
  reference:{type:String,index:true,sparse:true},
  description:String,balancePaise:Number,
  matchStatus:{type:String,enum:CONNECT_MATCH_STATUSES},
  observationId:{type:Types.ObjectId,ref:'PaymentObservation'},
  raw:Object,
},{timestamps:true}));
// Durable admin alerts (the /alerts feed is otherwise derived from bookings;
// connect events need a persisted row so a poll gap never loses them).
export const AdminAlert=model('AdminAlert',new Schema({
  type:{type:String,required:true,index:true},
  title:{type:String,required:true},body:String,
  severity:{type:String,enum:['info','warning','critical'],default:'info'},
  dedupeKey:{type:String,unique:true,sparse:true,index:true},
  observationId:{type:Types.ObjectId,ref:'PaymentObservation'},
  caseId:{type:Types.ObjectId,ref:'PaymentReconciliationCase'},
  bookingId:{type:Types.ObjectId,ref:'Booking'},
  attemptId:{type:Types.ObjectId,ref:'PaymentAttempt'},
  deviceId:String,
  readAt:Date,
},{timestamps:true}));

Booking.schema.index({stationId:1,scheduledStartAt:1});
Booking.schema.index({date:1,startMin:1});
Booking.schema.index({stationId:1,date:1,startMin:1,endMin:1});
Booking.schema.index({paymentStatus:1,paymentClaimedAt:-1});
Booking.schema.index({createdAt:-1});
Booking.schema.index({checkedInAt:-1});
Booking.schema.index({actualEndAt:-1});
Booking.schema.index({'cancel.at':-1});
Booking.schema.index({userId:1,createdAt:-1});
Payment.schema.index({createdAt:-1});
Payment.schema.index({status:1,createdAt:-1});
AdminAlert.schema.index({createdAt:-1});
