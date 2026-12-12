export const config={api:{bodyParser:{sizeLimit:"1mb"}}};
const SUPABASE_URL=String(process.env.SUPABASE_URL||"").replace(/\/+$/,"");
const SERVICE_KEY=process.env.SUPABASE_SERVICE_ROLE_KEY||process.env.SUPABASE_SECRET_KEY||"";
const ANON_KEY=process.env.SUPABASE_ANON_KEY||"";
const INTERNAL_API_KEY=process.env.BLUEVERA_INTERNAL_API_KEY||"";
const RATING_VERSION="bluevera-v7-20-40-30-10";

function clean(value){return String(value??"").replace(/\s+/g," ").trim();}
function normalize(value){return clean(value).toLowerCase();}
function clamp(value,minimum,maximum){
const number=Number(value);
if(!Number.isFinite(number))return minimum;
return Math.max(minimum,Math.min(maximum,Math.round(number)));
}
function normalizeAddress(value){return clean(value).toLowerCase().replace(/[.,#]/g," ").replace(/\bwest\b/g,"w").replace(/\beast\b/g,"e").replace(/\bnorth\b/g,"n").replace(/\bsouth\b/g,"s").replace(/\bstreet\b/g,"st").replace(/\bavenue\b/g,"ave").replace(/\broad\b/g,"rd").replace(/\bdrive\b/g,"dr").replace(/\blane\b/g,"ln").replace(/\bboulevard\b/g,"blvd").replace(/\bcourt\b/g,"ct").replace(/\bplace\b/g,"pl").replace(/\bcircle\b/g,"cir").replace(/\bterrace\b/g,"ter").replace(/\bparkway\b/g,"pkwy").replace(/\b(arizona|az|phoenix|glendale|scottsdale|tempe|mesa|chandler|gilbert|paradise valley)\b/g," ").replace(/\b\d{5}(?:-\d{4})?\b/g," ").replace(/\s+/g," ").trim();}
function addressParts(value){
const normalized=normalizeAddress(value);
const parts=normalized.split(" ").filter(Boolean);
const number=parts.find(part=>/^\d+[a-z]?$/.test(part))||"";
const words=parts.filter(part=>!/^\d+[a-z]?$/.test(part));
return{normalized,number,words};
}
function addressesMatch(firstAddress,secondAddress){
const first=addressParts(firstAddress);
const second=addressParts(secondAddress);
if(!first.normalized||!second.normalized)return false;
if(first.number&&second.number&&first.number!==second.number){return false;}
if(first.normalized===second.normalized)return true;
if(first.normalized.includes(second.normalized)||second.normalized.includes(first.normalized)){return true;}
const sharedWords=first.words.filter(word=>word.length>=3&&second.words.includes(word));
return sharedWords.length>=1;
}
function mergeUniqueRows(...groups){
const rows=new Map();
groups.flat().forEach(row=>{
if(!row)return;
const key=clean(row.id)||[clean(row.property_id),clean(row.property_address),clean(row.created_at),clean(row.statement),clean(row.description),clean(row.note)].join("|");
if(!rows.has(key))rows.set(key,row);
});
return Array.from(rows.values());
}
function dedupeHomeownerUpdates(rows){
const unique=new Map();
(Array.isArray(rows)?rows:[]).forEach((row,index)=>{
const key=clean(row?.update_type||row?.system_name||row?.category||row?.title||row?.work_type).toLowerCase().replace(/[^a-z0-9]+/g," ").trim()||`record-${clean(row?.id)||index}`;
const existing=unique.get(key);
const rank=item=>{
const status=clean(item?.verification_status||item?.record_status||item?.status).toLowerCase();
return{evidence:/verified/.test(status)?3:/documented|receipt|invoice|permit/.test(status)?2:1,time:Date.parse(item?.updated_at||item?.created_at||item?.completed_date||item?.approximate_date||"")||0};
};
if(!existing){unique.set(key,row);return;}
const oldRank=rank(existing);
const newRank=rank(row);
if(newRank.evidence>oldRank.evidence||(newRank.evidence===oldRank.evidence&&newRank.time>oldRank.time)){unique.set(key,row);}
});
return Array.from(unique.values());
}
function ratingBand(score){
if(score>=90)return"Premier Disclosure";
if(score>=75)return"Well Documented";
if(score>=60)return"Partial Disclosure";
if(score>=40)return"Limited Disclosure";
if(score>=20)return"Limited Documentation";
return"Incomplete";
}
async function supabaseRequest(path,options={}){
const response=await fetch(`${SUPABASE_URL}/rest/v1/${path}`,{...options,headers:{apikey:SERVICE_KEY,Authorization:`Bearer ${SERVICE_KEY}`,"Content-Type":"application/json",...(options.headers||{})}});
const text=await response.text();
let data=null;
try{data=text?JSON.parse(text):null;}
catch{data=text;}
if(!response.ok){throw new Error(data?.message||data?.error||data?.hint||text||`Supabase request failed (${response.status}).`);}
return data;
}
async function optionalSupabaseRequest(path,options={}){
try{
const data=await supabaseRequest(path,options);
return Array.isArray(data)?data:[];
}catch(error){
console.warn("Optional rating source unavailable:",path,error?.message);
return[];
}
}
async function verifySupabaseUser(req){
const authorization=clean(req.headers.authorization);
const token=authorization.replace(/^Bearer\s+/i,"").trim();
if(!token){throw new Error("Authentication token is missing.");}
if(!ANON_KEY){throw new Error("SUPABASE_ANON_KEY is not configured.");}
const response=await fetch(`${SUPABASE_URL}/auth/v1/user`,{headers:{apikey:ANON_KEY,Authorization:`Bearer ${token}`}});
const user=await response.json().catch(()=>null);
if(!response.ok||!user?.id){throw new Error("The login session is invalid or expired.");}
return user;
}
async function findProperty({propertyId,address}){
if(clean(propertyId)){
const rows=await supabaseRequest(`properties?id=eq.${encodeURIComponent(clean(propertyId))}&select=*&limit=1`,{method:"GET"});
return Array.isArray(rows)?rows[0]||null:null;
}
const normalizedAddress=normalizeAddress(address);
if(!normalizedAddress)return null;
const exactRows=await supabaseRequest(`properties?normalized_address=eq.${encodeURIComponent(normalizedAddress)}&select=*&limit=25`,{method:"GET"});
if(Array.isArray(exactRows)&&exactRows.length){
exactRows.sort((first,second)=>{
const firstCalculated=first.rating_updated_at&&first.current_rating!==null&&first.current_rating!==undefined?1:0;
const secondCalculated=second.rating_updated_at&&second.current_rating!==null&&second.current_rating!==undefined?1:0;
if(firstCalculated!==secondCalculated){return secondCalculated-firstCalculated;}
return((Date.parse(second.rating_updated_at||second.updated_at||second.created_at||"")||0)-(Date.parse(first.rating_updated_at||first.updated_at||first.created_at||"")||0));
});
return exactRows[0];
}
const allRows=await supabaseRequest("properties?select=*&order=created_at.desc&limit=1000",{method:"GET"});
const matches=(Array.isArray(allRows)?allRows:[]).filter(property=>addressesMatch(address,property.full_address||property.address||property.street||""));
matches.sort((first,second)=>{
const firstCalculated=first.rating_updated_at&&first.current_rating!==null&&first.current_rating!==undefined?1:0;
const secondCalculated=second.rating_updated_at&&second.current_rating!==null&&second.current_rating!==undefined?1:0;
if(firstCalculated!==secondCalculated){return secondCalculated-firstCalculated;}
return((Date.parse(second.rating_updated_at||second.updated_at||second.created_at||"")||0)-(Date.parse(first.rating_updated_at||first.updated_at||first.created_at||"")||0));
});
return matches[0]||null;
}
async function loadPropertyEntries(propertyId){
const encodedId=encodeURIComponent(propertyId);
const[reportEntries,historyItems,listingSources,permanentHistoryRecords]=await Promise.all([
optionalSupabaseRequest(`property_report_entries?property_id=eq.${encodedId}&select=*`,{method:"GET"}),
optionalSupabaseRequest(`property_history_items?property_id=eq.${encodedId}&status=eq.active&select=*`,{method:"GET"}),
optionalSupabaseRequest(`property_listing_sources?property_id=eq.${encodedId}&select=*`,{method:"GET"}),
optionalSupabaseRequest(`property_history_records?property_id=eq.${encodedId}&select=*`,{method:"GET"})
]);
const normalizedHistoryItems=historyItems.map(row=>normalizeContributorEntry({...row,system_name:row.item_label||row.category,statement:row.description||row.item_label,event_year:row.year,event_date:row.year?`${row.year}-01-01`:row.created_at,source_type:row.source_type||"listing_claim",verification_status:row.verified_status||"listing_claim_not_verified"},{propertyId,category:"Property History Item",sourceType:"listing_claim",sourceName:"Listing Claim",verificationStatus:"listing_claim_not_verified"}));
const normalizedListingSources=listingSources.map(row=>normalizeContributorEntry({...row,category:"Public Listing Remarks",system_name:"Public Listing Remarks",statement:row.pasted_text||row.source_name||"Public listing remarks",source_type:"listing_source",source_name:row.source_name||"Public Listing Remarks",verification_status:row.review_status||"listing_claim_not_verified"},{propertyId,category:"Public Listing Remarks",sourceType:"listing_source",sourceName:"Public Listing Remarks",verificationStatus:"listing_claim_not_verified"}));
const normalizedPermanentHistoryRecords=permanentHistoryRecords.map(row=>{
const isArmls=normalize(row.source_name)==="armls"||normalize(row.verification_status)==="listing_reported"||normalize(row.history_type)==="listing_update";
return normalizeContributorEntry({...row,category:row.history_type||"Property History Record",system_name:row.system_type||row.event_type||"",statement:row.statement||(row.system_type&&row.event_year?`${row.system_type} update reported for ${row.event_year}`:"Property history record"),event_year:row.event_year,event_date:row.event_date||null,source_type:isArmls?"armls_listing_history":row.history_type||"property_history_record",source_name:row.source_name||(isArmls?"ARMLS":"Property History"),verification_status:row.verification_status||(isArmls?"listing_reported":"submitted")},{propertyId,category:"Property History Record",sourceType:isArmls?"armls_listing_history":"property_history_record",sourceName:isArmls?"ARMLS":"Property History",verificationStatus:isArmls?"listing_reported":"submitted"});
});
return mergeUniqueRows(reportEntries,normalizedHistoryItems,normalizedListingSources,normalizedPermanentHistoryRecords);
}
async function loadSoldArmlsRatingEntries(property){
const parcelRaw=clean(property?.apn||property?.parcel_number);
const parcelKey=parcelRaw.toUpperCase().replace(/[^A-Z0-9]/g,"");
const parcelForms=new Set([parcelRaw]);
if(/^\d{8}[A-Z]?$/.test(parcelKey)){
parcelForms.add(`${parcelKey.slice(0,3)}-${parcelKey.slice(3,5)}-${parcelKey.slice(5)}`);
}
const address=clean(property?.full_address||property?.address||property?.street);
const normalized=normalizeAddress(address);
const streetNumber=normalized.match(/^\d+/)?.[0]||"";
const candidates=new Map();
async function collect(filter){
const rows=await optionalSupabaseRequest(`armls_sold_properties?select=*&${filter}&limit=500`,{method:"GET"});
for(const row of rows){if(clean(row.mls_number))candidates.set(clean(row.mls_number),row);}
}
for(const form of parcelForms){if(form)await collect(`parcel_number=eq.${encodeURIComponent(form)}`);}
if(streetNumber){await collect(`property_address=ilike.${encodeURIComponent(streetNumber+" %")}`);}
const propertyZip=clean(property?.zip||property?.zip_code||address.match(/\b\d{5}\b/)?.[0]);
const output=[];
const systems=["roof","hvac","electrical","plumbing","pool","kitchen","bathrooms","flooring","room_additions"];
const currentYear=new Date().getFullYear();
const seen=new Set();
for(const sold of candidates.values()){
const soldParcel=clean(sold.parcel_number).toUpperCase().replace(/[^A-Z0-9]/g,"");
const sameParcel=Boolean(parcelKey&&soldParcel&&parcelKey===soldParcel);
const sameAddress=Boolean(normalized&&normalizeAddress(sold.property_address)===normalized);
if(!sameParcel&&!sameAddress)continue;
if(propertyZip&&clean(sold.zip_code)&&propertyZip!==clean(sold.zip_code))continue;
const mls=clean(sold.mls_number);
for(const system of systems){
const year=Number(sold[`${system}_year`]);
if(!Number.isInteger(year)||year<1900||year>currentYear+1)continue;
const key=`${mls}|${system}|${year}`;
if(seen.has(key))continue;
seen.add(key);
output.push({id:`sold-mls-${key}`,property_id:property.id,category:"listing_update",system_name:system,event_year:year,statement:`${system} update reported for ${year}${clean(sold[system])?` (${clean(sold[system])})`:""}`,source_type:"armls_listing_history",source_name:"ARMLS",verification_status:"listing_reported"});
}
}
return output;
}
async function loadHomeownerConfirmedAgentEntries(property){
const address=clean(property?.full_address||property?.address||property?.street);
const normalized=normalizeAddress(address);
if(!normalized)return[];
const number=normalized.match(/^\d+/)?.[0];
if(!number)return[];
const rows=await optionalSupabaseRequest(`agent_homeowner_verifications?status=eq.completed&property_address=ilike.${encodeURIComponent(number+" %")}`+`&select=id,property_address,reviewed_updates,completed_at&order=completed_at.desc&limit=500`,{method:"GET"});
const latest=new Map();
for(const row of rows){
if(normalizeAddress(row.property_address)!==normalized)continue;
for(const item of(Array.isArray(row.reviewed_updates)?row.reviewed_updates:[])){
const key=majorSystemKey({system_name:item.system});
if(!key||latest.has(key))continue;
latest.set(key,{item,row});
}
}
return[...latest.entries()].flatMap(([system,{item,row}])=>{
if(!['confirmed','corrected'].includes(item.action))return[];
const year=Number(item.confirmed_year);
if(!Number.isInteger(year)||year<1900||year>new Date().getFullYear()+1)return[];
return[{id:`homeowner-confirmed-${row.id}-${system}`,property_id:property.id,category:"Agent-submitted, homeowner-confirmed system year",system_name:system,event_year:year,event_date:row.completed_at,source_type:"homeowner_confirmation",source_name:"Homeowner (agent submitted)",verification_status:"homeowner_confirmed_not_document_verified",statement:`${system} year ${year} confirmed or corrected by homeowner; documentation not verified`,created_at:row.completed_at}];
});
}
async function loadHomeownerSystemYearEntries(property){
const propertyId=clean(property?.id);
if(!propertyId)return[];
const address=clean(property.full_address||property.address||property.street);
const normalizedAddress=normalizeAddress(address);
const number=normalizedAddress.match(/^\d+[a-z]?(?=\s|$)/)?.[0]||"";
const zipOf=value=>clean(value).match(/\b\d{5}(?:-\d{4})?\b/)?.[0]?.slice(0,5)||"";
const zip=zipOf(property.zip||property.zip_code||address);
const fields="id,property_id,property_address,system_type,installed_year,status,created_at,updated_at";
const[linked,unlinked]=await Promise.all([
optionalSupabaseRequest(`homeowner_system_records?property_id=eq.${encodeURIComponent(propertyId)}&status=eq.owner_confirmed&select=${fields}`,{method:"GET"}),
number&&normalizedAddress&&zip?optionalSupabaseRequest(`homeowner_system_records?property_id=is.null&property_address=ilike.${encodeURIComponent(number+" %")}&status=eq.owner_confirmed&select=${fields}`,{method:"GET"}):Promise.resolve([])
]);
const matches=mergeUniqueRows(linked.filter(row=>clean(row.property_id)===propertyId),unlinked.filter(row=>!clean(row.property_id)&&normalizeAddress(row.property_address)===normalizedAddress&&zipOf(row.property_address)===zip));
const allowedSystems=new Set(["hvac","roof","water_heater","electrical","plumbing","sewer_line"]);
const currentYear=new Date().getFullYear();
const built=Number(property.year_built);
const hasBuildYear=Number.isInteger(built)&&built>=1900&&built<=currentYear;
return matches.flatMap(row=>{
const system=normalize(row.system_type);
const year=Number(row.installed_year);
if(normalize(row.status)!=="owner_confirmed"||!allowedSystems.has(system)||!Number.isInteger(year)||year<1900||year>currentYear||(hasBuildYear&&year<built))return[];
return[{id:`homeowner-system-year-${row.id}`,property_id:propertyId,category:"Homeowner-confirmed system year",system_name:system,event_year:year,statement:`${system} installation year ${year} reported by homeowner`,source_type:"homeowner_system_record",source_name:"Homeowner",verification_status:"homeowner_confirmed_not_document_verified",created_at:row.created_at||null,updated_at:row.updated_at||row.created_at||null}];
});
}
async function loadRatingInput(propertyId){
const rows=await optionalSupabaseRequest(`property_rating_inputs?property_id=eq.${encodeURIComponent(propertyId)}&select=*&limit=1`,{method:"GET"});
return rows[0]||null;
}
async function loadRatingAdjustments(propertyId){
return optionalSupabaseRequest(`property_rating_adjustments?property_id=eq.${encodeURIComponent(propertyId)}&select=*&order=created_at.asc`,{method:"GET"});
}
function isActiveDocument(row){
if(row?.deleted_at||row?.is_deleted===true)return false;
return![row?.status,row?.verification_status,row?.record_status].some(value=>["deleted","archived","rejected","removed"].includes(normalize(value)));
}
async function loadPropertyDocuments(property){
const propertyId=clean(property?.id);
const propertyAddress=clean(property?.full_address||property?.address||property?.street);
const[propertyDocuments,sellerDocuments,contractorDocuments]=await Promise.all([
optionalSupabaseRequest("property_documents?select=*&order=created_at.desc&limit=1000",{method:"GET"}),
optionalSupabaseRequest("seller_documents?select=*&order=created_at.desc&limit=1000",{method:"GET"}),
optionalSupabaseRequest("contractor_documents?select=*,contractor_work_submissions(property_id,property_address)&order=created_at.desc&limit=1000",{method:"GET"})
]);
const belongsToProperty=row=>{
const linkedPropertyId=clean(row.property_id||row.contractor_work_submissions?.property_id);
if(linkedPropertyId&&linkedPropertyId===propertyId)return true;
const rowAddress=clean(row.property_address||row.address_text||row.address||row.contractor_work_submissions?.property_address);
return Boolean(propertyAddress&&rowAddress&&addressesMatch(propertyAddress,rowAddress));
};
return mergeUniqueRows(propertyDocuments.filter(row=>belongsToProperty(row)&&isActiveDocument(row)),sellerDocuments.filter(row=>belongsToProperty(row)&&isActiveDocument(row)),contractorDocuments.filter(row=>belongsToProperty(row)&&isActiveDocument(row)));
}
function normalizeContributorEntry(row,defaults={}){
return{
id:row.id||null,
property_id:row.property_id||defaults.propertyId||null,
category:row.category||row.update_type||row.work_type||defaults.category||"Property Record",
system_name:row.system_name||row.update_type||row.work_type||defaults.systemName||"",
event_year:row.event_year||row.year||null,
event_date:row.event_date||row.approximate_date||row.completed_date||row.created_at||null,
statement:clean(row.statement||row.note||row.description||row.update_type||row.work_type||"Property record"),
source_type:row.source_type||defaults.sourceType||"property_record",
source_name:row.source_name||row.contractor||row.email||row.contractors?.business_name||defaults.sourceName||"",
verification_status:row.verification_status||row.record_status||row.status||defaults.verificationStatus||"submitted",
document_type:row.document_type||(row.permit_number?"permit":""),
document_url:row.document_url||row.file_url||"",
status:row.status||null,
record_status:row.record_status||null,
deleted_at:row.deleted_at||null,
is_deleted:row.is_deleted===true,
maintenance_action:row.work_action||row.action_type||row.work_status||row.action||row.service_type||row.update_type||row.work_type||"",
maintenance_event_date:row.service_date||row.work_date||row.completed_date||row.approximate_date||row.event_date||null,
maintenance_event_year:row.service_year||row.work_year||row.event_year||row.year||null,
maintenance_property_id:row.property_id||null,
maintenance_property_address:row.property_address||row.address_text||row.address||"",
created_at:row.created_at||null,
updated_at:row.updated_at||row.created_at||null
};
}
async function loadContributorEntries(property){
const propertyId=clean(property.id);
const encodedId=encodeURIComponent(propertyId);
const propertyAddress=clean(property.full_address||property.address||property.street);
const[homeownerById,contractorById,allHomeownerUpdates,allContractorWork]=await Promise.all([
optionalSupabaseRequest(`homeowner_updates?property_id=eq.${encodedId}&select=*`,{method:"GET"}),
optionalSupabaseRequest(`contractor_work_submissions?property_id=eq.${encodedId}&select=*,contractors(business_name,phone,email,license_number,insurance_status)`,{method:"GET"}),
optionalSupabaseRequest("homeowner_updates?status=eq.active&select=*&order=created_at.desc",{method:"GET"}),
optionalSupabaseRequest("contractor_work_submissions?select=*,contractors(business_name,phone,email,license_number,insurance_status)&order=created_at.desc",{method:"GET"})
]);
const homeownerByAddress=allHomeownerUpdates.filter(row=>addressesMatch(propertyAddress,row.property_address));
const contractorByAddress=allContractorWork.filter(row=>addressesMatch(propertyAddress,row.property_address));
const homeownerUpdates=dedupeHomeownerUpdates(mergeUniqueRows(homeownerById,homeownerByAddress));
const contractorWork=mergeUniqueRows(contractorById,contractorByAddress);
const entries=[
...homeownerUpdates.map(row=>normalizeContributorEntry(row,{propertyId,category:"Homeowner Reported Update",sourceType:"homeowner_update",sourceName:"Homeowner",verificationStatus:"homeowner_submitted"})),
...contractorWork.map(row=>normalizeContributorEntry(row,{propertyId,category:"Contractor Work Record",sourceType:"contractor_record",sourceName:"Contractor",verificationStatus:"contractor_submitted"}))
];
return{entries,counts:{homeownerUpdates:homeownerUpdates.length,homeownerByPropertyId:homeownerById.length,homeownerByAddress:homeownerByAddress.length,contractorWork:contractorWork.length,contractorByPropertyId:contractorById.length,contractorByAddress:contractorByAddress.length}};
}
function entryText(entry){
return normalize([entry.category,entry.system_name,entry.statement,entry.source_type,entry.source_name,entry.verification_status,entry.document_type].filter(Boolean).join(" "));
}
function documentText(document){
return normalize([document.document_type,document.type,document.category,document.title,document.name,document.file_name,document.statement,document.note,document.description,document.system_name,document.source_type,document.source_name].filter(Boolean).join(" ")).replace(/[^a-z0-9]+/g," ").replace(/\s+/g," ").trim();
}
function containsAny(text,terms){return terms.some(term=>text.includes(term));}
function hasEntryMatching(entries,terms){return entries.some(entry=>containsAny(entryText(entry),terms));}
function hasDocumentMatching(documents,terms){return documents.some(document=>containsAny(documentText(document),terms));}

function majorSystemKey(entry){
const explicit=normalize(entry?.system_name||entry?.system_type||"");
const text=explicit||entryText(entry);
if(containsAny(text,["water heater","water_heater","waterheater","tankless"]))return"waterHeater";
if(containsAny(text,["sewer","sewer line","sewer_line"]))return"sewer";
if(containsAny(text,["plumbing","supply/drain","supply drain"]))return"plumbing";
if(containsAny(text,["hvac","air conditioner","air conditioning","furnace","heat pump"]))return"hvac";
if(containsAny(text,["roof","shingle","underlayment"]))return"roof";
if(containsAny(text,["electrical","breaker panel","breaker"]))return"electrical";
return"";
}
function entryHasSystemYear(entry){
const directYear=Number(entry?.event_year||entry?.year||0);
if(Number.isFinite(directYear)&&directYear>=1900&&directYear<=2100){return true;}
const text=clean([entry?.statement,entry?.description,entry?.note,Object.prototype.hasOwnProperty.call(entry,"maintenance_event_date")?entry.maintenance_event_date:entry?.event_date,entry?.approximate_date,entry?.completed_date].filter(Boolean).join(" "));
return Boolean(text.match(/\b(19\d{2}|20\d{2}|2100)\b/));
}
function entrySystemYear(entry){
const directYear=Number(entry?.event_year||entry?.year||0);
if(Number.isFinite(directYear)&&directYear>=1900&&directYear<=2100){return Math.round(directYear);}
const text=clean([entry?.statement,entry?.description,entry?.note,Object.prototype.hasOwnProperty.call(entry,"maintenance_event_date")?entry.maintenance_event_date:entry?.event_date,entry?.approximate_date,entry?.completed_date].filter(Boolean).join(" "));
const match=text.match(/\b(19\d{2}|20\d{2}|2100)\b/);
return match?Number(match[1]):null;
}
function majorSystemSourceLevel(entry){
const sourceType=normalize(entry?.source_type);
const sourceName=normalize(entry?.source_name);
const verificationStatus=normalize(entry?.verification_status);
const text=entryText(entry);
if(sourceType==="listing_source"||sourceType==="public_listing_history"||normalize(entry?.category).includes("public listing remarks")){
return{level:"other",label:"Advertising remarks — no system-year credit",points:0};
}
const homeowner=sourceType.includes("homeowner")||sourceName.includes("homeowner")||containsAny(text,["homeowner submitted","homeowner reported","owner reported","owner update"]);
if(homeowner){return{level:"homeowner",label:"Homeowner reported",points:5};}
const documented=containsAny(verificationStatus,["verified","documented","permit_documented","contractor_documented","verified_by_document"])||(containsAny(sourceType,["contractor_record","permit_record"])&&containsAny(text,["documented","verified","receipt","invoice","permit"]));
if(documented){return{level:"documented",label:"Documented / verified",points:5};}
const listing=sourceType.includes("listing")||sourceType.includes("armls")||sourceName.includes("armls")||verificationStatus==="listing_reported"||containsAny(text,["armls","listing claim","listing update","public listing history"]);
if(listing){return{level:"armls",label:"ARMLS / listing reported",points:5};}
return{level:"other",label:"Other property record",points:0};
}

function calculateMajorSystemPoints(entries,property={}){
const weights={hvac:8,roof:8,waterHeater:7,electrical:7,plumbing:5,sewer:5};
const names={hvac:"HVAC",roof:"Roof",waterHeater:"Water Heater",electrical:"Electrical Panel",plumbing:"Plumbing",sewer:"Sewer Line"};
const systems=Object.fromEntries(Object.keys(weights).map(key=>[key,{label:names[key],maximum:weights[key],points:0,source:"none",sourceLabel:"No year available",year:null,homeownerYear:null,armlsYear:null,documentedYear:null}]));
const sorted=[...(Array.isArray(entries)?entries:[])].sort((a,b)=>(Date.parse(a?.updated_at||a?.created_at||a?.event_date||"")||0)-(Date.parse(b?.updated_at||b?.created_at||b?.event_date||"")||0));
const rank={none:0,armls:1,homeowner:2,documented:3};
for(const entry of sorted){
const key=majorSystemKey(entry);
if(!key||!isActiveDocument(entry)||!entryHasSystemYear(entry)||hasMaintenanceActivity(entry)||isRepairOnlyActivity(entry)||[entry.status,entry.record_status,entry.verification_status].some(value=>/^(?:pending|draft|scheduled|planned|cancelled|canceled|inactive|reminder)$/.test(normalize(value))))continue;
const year=entrySystemYear(entry);
const built=Number(property.year_built);
if(!Number.isInteger(year)||year>new Date().getFullYear()||(Number.isInteger(built)&&built>=1900&&year<built))continue;
const source=majorSystemSourceLevel(entry);
if(!source.points)continue;
const system=systems[key];
if(source.level==="homeowner")system.homeownerYear=year;
if(source.level==="armls")system.armlsYear=year;
if(source.level==="documented")system.documentedYear=year;
if((rank[source.level]||0)>=(rank[system.source]||0)){
system.points=weights[key];
system.source=source.level;
system.sourceLabel=source.label;
system.year=year;
}
}
return{score:Object.values(systems).reduce((total,system)=>total+system.points,0),maximum:40,count:Object.values(systems).filter(system=>system.points>0).length,systems};
}

function isPermitDocument(row){
return[row?.document_type,row?.type,row?.category,row?.source_type].some(value=>/^(permit|permits|permit record|permit_record|permit document|permit_document|building permit)$/i.test(clean(value)));
}
function calculatePermitPoints(entries,ratingInput,documents=[]){
const permitEntries=[...entries,...documents].filter(isActiveDocument).filter(entry=>{
const status=normalize(entry.verification_status||entry.record_status);
const source=normalize(entry.source_type);
const text=entryText(entry);
if(/listing|armls|mls_remark/.test(source))return false;
if(/\b(no|not|unavailable|pending|unverified|unknown)\s+(permit|permits|found)\b/.test(text))return false;
return status==="permit_documented"||isPermitDocument(entry)||Boolean(clean(entry.permit_number))||/\bpermit (documented|found)\b/.test(text);
});
const rawCount=ratingInput?.permit_count;
const storedCount=rawCount===null||rawCount===undefined||clean(rawCount)===""?NaN:Number(rawCount);
const storedStatus=normalize(ratingInput?.permit_status);
const completed=["completed","found","not_found","no_permits","success","documented_records","clear"].includes(storedStatus);
const usable=completed&&Number.isInteger(storedCount)&&storedCount>=0;
const count=usable?storedCount:permitEntries.length;
const points=usable||permitEntries.length?5:0;
return{points,maximum:5,observedPoints:points,observedMaximum:5,count,status:usable?storedStatus:permitEntries.length?"documented_records":storedStatus||"not_checked",source:usable?"map_public_record_input":permitEntries.length?"documented_property_records":"none",scoringRule:"Five points for a completed permit search (even when zero permits are found) or a documented permit record; no volume bonus."};
}

function maintenanceText(row){
return normalize([row?.maintenance_action,row?.work_action,row?.action_type,row?.action,row?.work_type,row?.update_type,row?.category,row?.system_name,row?.system_type,row?.document_type,row?.title,row?.name,row?.file_name,row?.statement,row?.description,row?.note,row?.notes].filter(Boolean).join(" ")).replace(/[^a-z0-9]+/g," ").trim();
}
function hasMaintenanceActivity(row){
const text=maintenanceText(row).replace(/\b(?:replace(?:d|ment)?|change(?:d)?) (?:the )?(?:air |hvac )?filters?\b/g,"filter change").replace(/\b(?:air |hvac )?filters? (?:replace(?:d|ment)?|change(?:d)?)\b/g,"filter change");
if(/\b(?:replace(?:d|ment)?|install(?:ed|ation)?|upgrade(?:d)?|remodel(?:ed)?)\b/.test(text))return false;
const type=normalize(row?.source_type);
return["maintenance","maintenance_record","home_maintenance","service_record"].includes(type)||/\b(?:maintain(?:ed|ing)?|maintenance|serviced|routine service|service performed|preventive service|tune up|cleaning|cleaned|flushed|flush|filter change(?:d)?|pest treatment|termite treatment|tree trimming)\b/.test(text)||/\b(?:hvac|air conditioning|furnace|heat pump|water heater|plumbing|solar|roof|pool) service\b/.test(text);
}
function isMaintenanceActivity(row){
const text=maintenanceText(row);
if(/\b(?:not performed|not serviced|not maintained|no maintenance|no service|reminder|schedule|scheduled|upcoming|planned|due|recommended|needs maintenance|needs service|estimate|quote|cancelled|canceled)\b/.test(text))return false;
return hasMaintenanceActivity(row);
}
function isRepairOnlyActivity(row){
const text=maintenanceText(row);
return/\b(?:repair|repaired|repairs|leak repaired)\b/.test(text)&&!/\b(?:replace(?:d|ment)?|install(?:ed|ation)?|upgrade(?:d)?)\b/.test(text);
}
function maintenanceArea(row){
const text=maintenanceText(row);
if(/\b(?:water heater|tankless)\b/.test(text))return"waterHeater";
if(/\b(?:sewer|drain cleaning|drain line|sewer line)\b/.test(text))return"sewer";
if(/\b(?:hvac|air conditioning|air conditioner|furnace|heat pump|ductwork)\b/.test(text))return"hvac";
if(/\b(?:roof|roofing|gutter)\b/.test(text))return"roof";
if(/\b(?:electrical|breaker|panel|wiring)\b/.test(text))return"electrical";
if(/\b(?:plumbing|pipe|plmbg)\b/.test(text))return"plumbing";
if(/\bpool\b/.test(text))return"pool";
if(/\b(?:solar|photovoltaic)\b/.test(text))return"solar";
if(/\b(?:pest|termite)\b/.test(text))return"pest";
if(/\b(?:landscaping|irrigation|tree trimming)\b/.test(text))return"landscaping";
if(/\b(?:garage door|windows|window|doors)\b/.test(text))return"doorsWindows";
if(/\b(?:appliance|appliances)\b/.test(text))return"appliances";
return"other";
}
function actualMaintenanceYear(row){
const normalized=Object.prototype.hasOwnProperty.call(row,"maintenance_event_date");
const values=normalized?[row.maintenance_event_year,row.maintenance_event_date]:[row.service_year,row.work_year,row.event_year,row.year,row.service_date,row.work_date,row.completed_date,row.approximate_date,row.event_date,row.document_date];
const today=new Date();
for(const value of values){
const raw=clean(value);
const year=Number(raw.match(/\b(19\d{2}|20\d{2})\b/)?.[1]||0);
if(year<1900||year>today.getFullYear())continue;
if(/^\d{4}-\d{2}-\d{2}/.test(raw)&&Date.parse(raw)>today.getTime())continue;
return year;
}
return null;
}
function matchesMaintenanceProperty(row,property){
const linked=Object.prototype.hasOwnProperty.call(row,"maintenance_property_id")?clean(row.maintenance_property_id):clean(row.property_id||row.contractor_work_submissions?.property_id);
if(linked)return linked===clean(property.id);
const address=clean(property.full_address||property.address||property.street);
const rowAddress=clean(row.maintenance_property_address||row.property_address||row.address_text||row.address||row.contractor_work_submissions?.property_address);
const zipOf=value=>clean(value).match(/\b\d{5}(?:-\d{4})?\b/)?.[0]?.slice(0,5)||"";
const zip=zipOf(property.zip||property.zip_code||address);
return Boolean(zip&&zipOf(rowAddress)===zip&&normalizeAddress(rowAddress)&&normalizeAddress(rowAddress)===normalizeAddress(address));
}
function calculateMaintenanceScore(property,entries,documents){
const labels={hvac:"HVAC",roof:"Roof",waterHeater:"Water heater",electrical:"Electrical",plumbing:"Plumbing",sewer:"Sewer / drain",pool:"Pool",solar:"Solar",pest:"Pest treatment",landscaping:"Landscaping",doorsWindows:"Doors / windows",appliances:"Appliances",other:"Other maintenance"};
const areas=new Map();
for(const row of[...entries,...documents]){
if(!row||!isActiveDocument(row)||!matchesMaintenanceProperty(row,property))continue;
const source=normalize(row.source_type);
const statuses=[row.status,row.record_status,row.verification_status].map(normalize);
if(/listing|armls|mls_remark/.test(source)||statuses.some(status=>/^(?:pending|draft|scheduled|planned|cancelled|canceled|inactive|deleted|archived|rejected|removed|reminder)$/.test(status)))continue;
if(!isMaintenanceActivity(row)||isRepairOnlyActivity(row))continue;
const year=actualMaintenanceYear(row);
const built=Number(property.year_built);
if(!year||(Number.isInteger(built)&&built>=1900&&year<built))continue;
const area=maintenanceArea(row);
if(!areas.has(area)||year>areas.get(area).year){
areas.set(area,{label:labels[area],year,points:2});
}
}
const recordedAreas=[...areas.values()].sort((a,b)=>b.year-a.year||a.label.localeCompare(b.label));
return{score:Math.min(10,2*recordedAreas.length),maximum:10,count:recordedAreas.length,categories:recordedAreas.map((area,index)=>({...area,points:index<5?2:0})),scoringRule:"Two points per distinct dated completed maintenance category, to a maximum of ten. Duplicates, reminders, future work, replacements and repair-only records do not earn maintenance points."};
}

function calculateHistoryScore(property,entries,ratingInput,homeownerSystemYearEntries=[],permitResult=calculatePermitPoints(entries,ratingInput)){
const breakdown={};
let coreFields=0;
if(clean(property.full_address||property.address||property.street)){coreFields+=1;}
if(property.year_built)coreFields+=1;
if(property.living_sqft)coreFields+=1;
if(clean(property.apn)||(property.latitude!==null&&property.longitude!==null)){coreFields+=1;}
const propertyRecordPoints=clean(property.full_address||property.address||property.street)?20:0;
breakdown.propertyRecord={label:"Core property record available",score:propertyRecordPoints,maximum:20,fieldsAvailable:coreFields};
const existingMajorSystems=calculateMajorSystemPoints(entries,property);
const missingSystemEntries=homeownerSystemYearEntries.filter(entry=>{
const key=majorSystemKey(entry);
return key&&!existingMajorSystems.systems[key]?.points;
});
const majorSystemResult=missingSystemEntries.length?calculateMajorSystemPoints([...entries,...missingSystemEntries],property):existingMajorSystems;
breakdown.majorSystems={label:"Major system years",score:majorSystemResult.score,maximum:40,count:majorSystemResult.count,systems:majorSystemResult.systems,scoringRule:"One year-credit per system: HVAC 8, Roof 8, Water Heater 7, Electrical 7, Plumbing 5, Sewer 5. Confirmed homeowner reports and qualifying structured MLS years can qualify; public advertising remarks cannot."};
breakdown.permitInformation={label:"Permit information (credited in permits and documentation)",score:0,maximum:0,observedScore:permitResult.observedPoints,observedMaximum:permitResult.observedMaximum,count:permitResult.count,status:permitResult.status,source:permitResult.source};
const listingEntries=entries.filter(entry=>{
const sourceType=normalize(entry.source_type);
return(sourceType.includes("listing")||sourceType==="public_listing_history");
});
breakdown.publicListingRemarks={label:"Public listing remarks (diagnostic only)",score:0,maximum:0,count:listingEntries.length,observed:listingEntries.length>0};
const datedEntries=listingEntries.filter(entry=>Boolean(entry.event_year||entry.event_date));
breakdown.datedInformation={label:"Dated listing information (diagnostic only)",score:0,maximum:0,count:datedEntries.length,observed:datedEntries.length>0};
const homeownerEntries=entries.filter(entry=>containsAny(entryText(entry),["homeowner","owner update"]));
const contractorEntries=entries.filter(entry=>containsAny(entryText(entry),["contractor","licensed contractor"]));
const inspectorEntries=entries.filter(entry=>containsAny(entryText(entry),["inspector","inspection"]));
const warrantyEntries=entries.filter(entry=>containsAny(entryText(entry),["home warranty","warranty company","insurance claim","insurance company"]));
breakdown.contributorRecords={label:"Contributor records (diagnostic only)",score:0,maximum:0,counts:{homeowner:homeownerEntries.length,contractor:contractorEntries.length,inspector:inspectorEntries.length,warrantyOrInsurance:warrantyEntries.length}};
const score=clamp(propertyRecordPoints+majorSystemResult.score,0,60);
return{score,maximum:60,breakdown};
}

function calculateDocumentScore(entries,documents){
entries=entries.filter(row=>!hasMaintenanceActivity(row)&&!isPermitDocument(row));
documents=documents.filter(row=>!hasMaintenanceActivity(row)&&!isPermitDocument(row));
const documentedEntries=entries.filter(entry=>entry.source_type!=="homeowner_confirmation").filter(isActiveDocument).filter(entry=>{
const status=normalize(entry.verification_status);
return Boolean(clean(entry.document_url||entry.file_url||entry.storage_path)||(status==="uploaded"&&/\.(pdf|png|jpe?g|webp)\b/i.test([entry.file_name,entry.title,entry.name,entry.statement].filter(Boolean).join(" ")))||["verified","verified_by_document","document_uploaded","documentation_mentioned","permit_documented","contractor_documented"].includes(status));
});
const combinedDocuments=[...documents.filter(isActiveDocument),...documentedEntries];
const rules=[
{key:"inspectionReport",label:"Inspection Report",maximum:12,terms:["inspection report","home inspection","inspection page"]},
{key:"sellerDisclosure",label:"Seller Property Disclosure",maximum:12,terms:["seller disclosure","spds","property disclosure"]},
{key:"workRepairReceipts",label:"Work / Repair Receipts",maximum:10,terms:["receipt","invoice","repair record","work order"]},
{key:"hoaDocuments",label:"HOA Documents",maximum:6,terms:["hoa document","homeowners association","cc&r","ccrs"]},
{key:"surveySitePlan",label:"Survey / Site Plan",maximum:6,terms:["survey","site plan","property sketch"]},
{key:"newHvacSystemReceipt",label:"New HVAC System Receipt",maximum:5,terms:["hvac replacement","new hvac","air conditioner replacement","furnace replacement"]},
{key:"poolEquipmentWork",label:"Pool Equipment / Work",maximum:3,terms:["pool equipment","pool pump","pool resurfacing","pool repair"]},
{key:"solarInformation",label:"Solar Information",maximum:2,terms:["solar","photovoltaic","power purchase agreement","solar lease"]}
];
const breakdown={};
rules.forEach(rule=>{
const found=hasDocumentMatching(combinedDocuments,rule.terms);
breakdown[rule.key]={label:rule.label,score:found?rule.maximum:0,maximum:rule.maximum,found};
});

const coverageRules=[
{key:"roofEvidence",label:"Roof evidence",terms:["roof","roofing"],maximum:6},
{key:"hvacEvidence",label:"HVAC evidence",terms:["hvac","heating","cooling","air conditioner","air conditioning","furnace"],maximum:6},
{key:"electricalEvidence",label:"Electrical / panel evidence",terms:["electrical","wiring","panel upgraded","panel replacement"],maximum:6},
{key:"plumbingEvidence",label:"Plumbing evidence",terms:["plumbing","plmbg","supply pipe","supply line"],maximum:6},
{key:"sewerEvidence",label:"Sewer / drain evidence",terms:["sewer","drain line","sewer line"],maximum:6},
{key:"waterHeaterEvidence",label:"Water heater evidence",terms:["water heater","tankless"],maximum:6},
{key:"windowsDoorsEvidence",label:"Windows / doors evidence",terms:["window","windows","door","doors"],maximum:6},
{key:"solarEvidence",label:"Solar documentation",terms:["solar","photovoltaic","lightreach","powerwall"],maximum:4},
{key:"poolEvidence",label:"Pool evidence",terms:["pool","pool pump"],maximum:4}
];
const supportedStatuses=["documented","verified","verified_by_document","permit_documented","contractor_documented","document_uploaded"];
const fileStatuses=["uploaded","document_uploaded","verified_by_document"];
const evidenceRows=[
...documents.filter(isActiveDocument).map(row=>({row,fromDocumentTable:true})),
...entries.filter(row=>row.source_type!=="homeowner_confirmation").filter(isActiveDocument).map(row=>({row,fromDocumentTable:false}))
];
const matchTerms=(text,terms)=>terms.some(term=>(" "+text+" ").includes(" "+term+" "));
const textOf=values=>normalize(values.filter(Boolean).join(" ")).replace(/[^a-z0-9]+/g," ").replace(/\s+/g," ").trim();

coverageRules.forEach(rule=>{
let best=0;
let evidenceLevel="none";
evidenceRows.forEach(({row,fromDocumentTable})=>{
const status=normalize(row.verification_status||row.record_status||row.status);
const hasFile=Boolean(fromDocumentTable||clean(row.document_url||row.file_url||row.storage_path)||(fileStatuses.includes(status)&&/\.(pdf|png|jpe?g|webp)\b/i.test([row.file_name,row.title,row.name,row.statement].filter(Boolean).join(" "))));
const supported=supportedStatuses.includes(status);
if(!hasFile&&!supported)return;
const explicit=textOf([row.category,row.system_name,row.system_type]);
const namedSystems=coverageRules.filter(candidate=>matchTerms(explicit,candidate.terms));
const description=textOf([row.file_name,row.title,row.name,row.statement,row.description,row.note]);
const matches=namedSystems.length?namedSystems.some(candidate=>candidate.key===rule.key):matchTerms(description,rule.terms);
if(!matches)return;
const points=hasFile?rule.maximum:rule.maximum/2;
if(points>best){
best=points;
evidenceLevel=hasFile?"supporting_file_available":"marked_documented_without_linked_file";
}
});
breakdown[rule.key]={label:rule.label,score:best,maximum:rule.maximum,found:best>0,evidenceLevel,note:"Best available evidence per system; duplicate records add no coverage points."};
});
const score=clamp(Object.values(breakdown).reduce((total,item)=>total+Number(item.score||0),0),0,25);
return{score,maximum:25,breakdown};
}

function buildImprovementItems(historyResult,documentResult,permitResult,maintenanceResult){
const items=[];
const history=historyResult.breakdown;
const documents=documentResult.breakdown;
if(history.majorSystems.score<history.majorSystems.maximum){
const missingSystems=Object.values(history.majorSystems.systems||{}).filter(system=>Number(system?.points||0)<Number(system?.maximum||0)).map(system=>system?.label).filter(Boolean);
items.push(missingSystems.length?`Add or confirm homeowner years for: ${missingSystems.join(", ")}.`:"Add or confirm homeowner years for the six major systems.");
}
if(!documents.inspectionReport.found){items.push("Upload an available inspection report.");}
if(!documents.sellerDisclosure.found){items.push("Upload the seller property disclosure when available.");}
if(!documents.workRepairReceipts.found&&documentResult.score<documentResult.maximum){items.push("Upload available repair receipts, invoices, or warranties.");}
if(permitResult.points<permitResult.maximum){items.push("Complete a permit history search or add available permit documentation.");}
if(maintenanceResult.score<maintenanceResult.maximum){items.push("Record completed and dated preventive maintenance for different parts of the home.");}
return items;
}

async function saveRating(propertyId,rating){
const now=new Date().toISOString();
const previousRows=await optionalSupabaseRequest(`property_ratings?property_id=eq.${encodeURIComponent(propertyId)}&select=*&limit=1`,{method:"GET"});
const previous=previousRows[0]||null;
const payload={
property_id:propertyId,
disclosure_rating:rating.score,
rating_level:rating.band,
base_rating:rating.baseRating,
history_score:rating.historyScore,
document_score:rating.documentScore,
rating_breakdown:rating.breakdown,
rating_improvement_items:rating.improvementItems,
formula_version:RATING_VERSION,
calculated_by:"central-server",
rating_input_counts:rating.inputCounts,
adjustment_total:rating.adjustmentTotal,
source_status:"calculated",
calculated_at:now,
updated_at:now
};
const rows=await supabaseRequest("property_ratings?on_conflict=property_id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify(payload)});
const saved=Array.isArray(rows)?rows[0]||null:null;
const previousRating=previous?Number(previous.disclosure_rating):null;
if(saved&&(previousRating===null||previousRating!==rating.score)){
await supabaseRequest("rating_audit_log",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify({
property_id:propertyId,
previous_rating:previousRating,
new_rating:rating.score,
points_changed:previousRating===null?rating.score:rating.score-previousRating,
source_type:"central_recalculation",
source_record_id:null,
reason:"Authoritative property rating recalculated from current stored inputs.",
formula_version:RATING_VERSION,
created_at:now
})});
}
const propertyRows=await supabaseRequest(`properties?id=eq.${encodeURIComponent(propertyId)}`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({
current_rating:rating.score,
rating_band:rating.band,
rating_version:RATING_VERSION,
rating_calculated_by:"central-server",
rating_updated_at:now
})});
const updatedProperty=Array.isArray(propertyRows)?propertyRows[0]||null:propertyRows;
return{ratingRecord:saved,property:updatedProperty};
}

export default async function handler(req,res){
res.setHeader("Content-Type","application/json");
res.setHeader("Cache-Control","no-store, max-age=0");
res.setHeader("Allow","POST, OPTIONS");
if(req.method==="OPTIONS"){return res.status(204).end();}
if(req.method!=="POST"){return res.status(405).json({success:false,error:"Method not allowed. Use POST."});}
if(!SUPABASE_URL||!SERVICE_KEY){return res.status(500).json({success:false,error:"Supabase server environment variables are not configured."});}

try{
const internalKey=clean(req.headers["x-bluevera-internal-key"]);
const user=internalKey&&INTERNAL_API_KEY&&internalKey===INTERNAL_API_KEY?{id:"bluevera-internal-server"}:await verifySupabaseUser(req);
const body=typeof req.body==="string"?JSON.parse(req.body):req.body||{};
const property=await findProperty({propertyId:body.propertyId||body.property_id,address:body.address||body.fullAddress});
if(user.id==="bluevera-internal-server"&&!clean(body.propertyId||body.property_id)&&property&&normalizeAddress(body.address||body.fullAddress)!==normalizeAddress(property.full_address||property.address||property.street)){
return res.status(404).json({success:false,error:"No exact property address match for verification."});
}
if(!property?.id){return res.status(404).json({success:false,error:"The property record was not found."});}

const[
reportEntries,
contributorResult,
documents,
ratingInput,
adjustments,
soldArmlsEntries,
confirmedAgentEntries,
homeownerSystemYearEntries
]=await Promise.all([
loadPropertyEntries(property.id),
loadContributorEntries(property),
loadPropertyDocuments(property),
loadRatingInput(property.id),
loadRatingAdjustments(property.id),
loadSoldArmlsRatingEntries(property),
loadHomeownerConfirmedAgentEntries(property),
loadHomeownerSystemYearEntries(property)
]);

const entries=[...reportEntries,...contributorResult.entries,...soldArmlsEntries,...confirmedAgentEntries];

// BlueVera Disclosure Rating v7
// Baseline property record: 20 points
// Six major system years: 40 points
// Permit coverage: 5 points
// Supporting documentation: 25 points
// Completed maintenance: 10 points

const permitResult=calculatePermitPoints(entries,ratingInput,documents);
const historyResult=calculateHistoryScore(property,entries,ratingInput,homeownerSystemYearEntries,permitResult);
const documentResult=calculateDocumentScore(entries,documents);
const maintenanceResult=calculateMaintenanceScore(property,entries,documents);

const finalHistoryScore=clamp(historyResult.score,0,60);
const permitDocumentationScore=clamp(permitResult.points+documentResult.score,0,30);
const maintenanceScore=clamp(maintenanceResult.score,0,10);
const finalDocumentScore=clamp(permitDocumentationScore+maintenanceScore,0,40);

const baseRating=clamp(finalHistoryScore+finalDocumentScore,0,100);
const adjustmentTotal=(Array.isArray(adjustments)?adjustments:[]).reduce((total,row)=>total+Number(row.adjustment_points||0),0);
const finalScore=clamp(baseRating+adjustmentTotal,0,100);

const improvementItems=buildImprovementItems(historyResult,documentResult,permitResult,maintenanceResult);
const sourceCounts=entries.reduce((counts,entry)=>{
const source=normalize(entry.source_type||"unknown").replace(/[^a-z0-9]+/g,"_");
counts[source]=(counts[source]||0)+1;
return counts;
},{});

const rating={
score:finalScore,
baseRating,
adjustmentTotal,
band:ratingBand(finalScore),
historyScore:finalHistoryScore,
documentScore:finalDocumentScore,

breakdown:{
publicHistory:finalHistoryScore,
publicHistoryMax:60,
uploadedDocumentation:finalDocumentScore,
uploadedDocumentationMax:40,

ratingSections:{
baseline:{
label:"Baseline property record",
score:historyResult.breakdown.propertyRecord.score,
maximum:20
},
majorSystems:{
label:"Six major system years",
score:historyResult.breakdown.majorSystems.score,
maximum:40
},
permitsDocumentation:{
label:"Permits and documentation",
score:permitDocumentationScore,
maximum:30,
permits:{score:permitResult.points,maximum:5},
supportingDocumentation:{score:documentResult.score,maximum:25}
},
maintenance:{
label:"Maintenance history",
score:maintenanceScore,
maximum:10
}
},

baseRating,
adjustmentTotal,
total:finalScore,
totalMax:100,

publicHistoryDetails:{
corePropertyRecord:historyResult.breakdown.propertyRecord,
permitsPublicRecords:historyResult.breakdown.permitInformation.score,
permitsPublicRecordsMax:historyResult.breakdown.permitInformation.maximum,
permitCount:historyResult.breakdown.permitInformation.count,
permitStatus:historyResult.breakdown.permitInformation.status,
publicListingRemarksEntered:historyResult.breakdown.publicListingRemarks.score,
remarksIncludeDates:historyResult.breakdown.datedInformation.score,
majorSystemsMentioned:historyResult.breakdown.majorSystems.score,
majorSystemsMax:historyResult.breakdown.majorSystems.maximum,
majorSystemDetails:historyResult.breakdown.majorSystems.systems,
contributorRecords:historyResult.breakdown.contributorRecords
},

uploadedDocumentationDetails:Object.fromEntries(Object.entries(documentResult.breakdown).map(([key,value])=>[key,Number(value?.score||0)])),

history:historyResult.breakdown,
documents:documentResult.breakdown,
permitCoverage:permitResult,
supportingDocumentation:{score:documentResult.score,maximum:25},
maintenance:maintenanceResult
},

improvementItems,

inputCounts:{
reportEntries:reportEntries.length,
soldArmlsEntries:soldArmlsEntries.length,
homeownerConfirmedAgentEntries:confirmedAgentEntries.length,
homeownerSystemYearEntries:homeownerSystemYearEntries.length,
contributorEntries:contributorResult.entries.length,
homeownerUpdates:contributorResult.counts.homeownerUpdates,
homeownerByPropertyId:contributorResult.counts.homeownerByPropertyId,
homeownerByAddress:contributorResult.counts.homeownerByAddress,
contractorWork:contributorResult.counts.contractorWork,
contractorByPropertyId:contributorResult.counts.contractorByPropertyId,
contractorByAddress:contributorResult.counts.contractorByAddress,
propertyDocuments:documents.length,
maintenanceCategories:maintenanceResult.count,
permitCount:historyResult.breakdown.permitInformation.count,
permitStatus:historyResult.breakdown.permitInformation.status,
adjustments:Array.isArray(adjustments)?adjustments.length:0,
sourceTypes:sourceCounts
}
};

const savedRating=await saveRating(property.id,rating);

return res.status(200).json({
success:true,
propertyId:property.id,
calculatedBy:"central-server",
ratingVersion:RATING_VERSION,
rating:rating.score,
band:rating.band,
historyScore:rating.historyScore,
documentScore:rating.documentScore,
permitDocumentationScore,
maintenanceScore,
breakdown:rating.breakdown,
improvementItems:rating.improvementItems,
inputCounts:rating.inputCounts,
property:savedRating.property,
ratingRecord:savedRating.ratingRecord,
calculatedForUser:user.id
});

}catch(error){
console.error("Central property rating calculation failed:",error);
const message=error?.message||"The property rating could not be calculated.";
const status=/authentication|session|token|expired/i.test(message)?401:500;
return res.status(status).json({success:false,error:message});
}
}
