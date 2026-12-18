import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import path from 'node:path';
async function handler(fetch,key='fixture',logs=[],info=[],abortSignal=AbortSignal) {
 const context=vm.createContext({console:{info:(...args)=>info.push(args),warn:(...args)=>logs.push(args)},Response,AbortSignal:abortSignal,setTimeout,clearTimeout,URL,URLSearchParams,Date,Intl,Map,Set,process:{env:key?{SEOUL_METRO_API_KEY:key}:{}},fetch});
 const cache=new Map();
 async function load(file){
  if(file.endsWith('/route-share-proof.js'))return new vm.SyntheticModule(['signRouteResult'],function(){this.setExport('signRouteResult',()=>null);},{context});
  if(cache.has(file))return cache.get(file);
  const text=await fs.readFile(file,'utf8');
  const mod=file.endsWith('.json')?new vm.SyntheticModule(['default'],function(){this.setExport('default',JSON.parse(text));},{context}):new vm.SourceTextModule(text,{context});
  cache.set(file,mod);
  await mod.link(name=>load(path.resolve(path.dirname(file),name.endsWith('.json')?name:name+'.js')));
  return mod;
 }
 const mod=await load(path.resolve('app/api/subway-route/route.js'));await mod.evaluate();return mod.namespace.GET;
}
const req=query=>({url:'https://app.test/api/subway-route?'+query});
function body(name='종각',code='0152',line='1호선',destination='강남'){
 return {header:{resultCode:'00'},body:{totalReqHr:1200,totalDstc:12000,totalCardCrg:1550,trsitNmtm:0,paths:[{dptreStn:{stnNm:name,stnCd:code,lineNm:line},arvlStn:{stnNm:destination,stnCd:'0222',lineNm:line},reqHr:1200,trsitYn:'N'}]}};
}
test('V2 uses the exact entry code, including transfer line and Seoul alias',async()=>{
 for(const [code,name,line]of [['0152','종각','1호선'],['2637','동묘앞','06호선'],['0319','종로3가','3호선'],['0150','서울','1호선']]){
  const get=await handler(async value=>{const q=new URL(value).searchParams;assert.equal(q.get('dptreStn'),code);assert.equal(q.get('arvlStn'),'0222');assert.equal(q.get('stationValueType'),'code');return Response.json(body(name,code,line));});
  const response=await get(req('station='+code+'&toCode=0222'));assert.equal(response.status,200);const d=await response.json();assert.equal(d.route.originCode,code);assert.equal(d.route.originLine,line.replace(/^0/,''));assert.equal(d.route.origin,code==='0150'?'서울역':name);
 }
});
test('legacy name and code requests retain their fixed Jongno origin',async()=>{
 const get=await handler(async value=>{const q=new URL(value).searchParams;assert.equal(q.get('dptreStn'),q.get('stationValueType')==='code'?'0154':'종로5가');return Response.json(body('종로5가','0154'));});
 for(const q of ['to=강남','toCode=0222']){const r=await get(req(q));assert.equal(r.status,200);assert.equal((await r.json()).route.origin,'종로5가');}
});
test('invalid origins, unknown destinations and same-station transfers never call the provider',async()=>{
 let calls=0;const get=await handler(async()=>{calls++;throw Error('unexpected fetch');});
 for(const code of ['','154','9999','0200'])assert.equal((await get(req('station='+code+'&toCode=0222'))).status,400);
 for(const q of ['station=0152&toCode=9999','station=0152&to=not-a-station','station=0152&toCode=0152','station=0319&toCode=0153'])assert.equal((await get(req(q))).status,400);
 assert.equal(calls,0);
});
test('typed official destinations are resolved to codes; all three criteria survive',async()=>{
 const seen=[];const get=await handler(async value=>{const q=new URL(value).searchParams;seen.push(q.get('searchType'));assert.equal(q.get('arvlStn'),'0222');assert.equal(q.get('dptreStn'),'0152');return Response.json(body());});
 for(const mode of ['duration','distance','transfer'])assert.equal((await get(req('station=0152&to=강남&mode='+mode))).status,200);
 assert.deepEqual(seen,['duration','distance','transfer']);
});
test('wrong origin, transfer line, station code and destination responses are rejected',async()=>{
 for(const fixture of [body('종로5가','0154'),body('종각','0152','2호선'),body('종각','0154'),body('종각','0152','1호선','강남구청')]){
  const get=await handler(async()=>Response.json(fixture));const r=await get(req('station=0152&toCode=0222'));assert.equal(r.status,422);assert.equal((await r.json()).code,'PARSE_ROUTE');
 }
});
test('concurrent station requests remain isolated and missing keys never call upstream',async()=>{
 const get=await handler(async value=>{const code=new URL(value).searchParams.get('dptreStn');return Response.json(code==='0152'?body():body('동묘앞','2637','6호선'));});
 const replies=await Promise.all(['0152','2637'].map(async code=>(await (await get(req('station='+code+'&toCode=0222'))).json()).route.originCode));assert.deepEqual(replies,['0152','2637']);
 const missing=await handler(()=>{throw Error('must not fetch');},null);assert.equal((await missing(req('station=0152&toCode=0222'))).status,503);
});

test('provider diagnostics retain the real error message and confirm parameters without exposing keys',async()=>{
 const logs=[],secret='fixture-secret+/%';
 const get=await handler(async()=>Response.json({header:{resultCode:'01',resultMsg:'APPLICATION_ERROR '+secret+' '+encodeURIComponent(secret)+' https://provider.test/?serviceKey='+encodeURIComponent(secret)+'\nfailed'}}),secret,logs);
 const response=await get(req('station=0154&toCode=0202'));
 assert.equal(response.status,422);const body=await response.json();assert.equal(body.code,'METRO_01');assert.equal(Object.hasOwn(body,'upstreamMessage'),false);
 assert.equal(logs.length,1);const diagnostic=logs[0][1];assert.equal(diagnostic.hasDeparture,true);assert.equal(diagnostic.hasArrival,true);assert.equal(diagnostic.stationValueType,'code');assert.match(diagnostic.upstreamMessage,/APPLICATION_ERROR/);
 const text=JSON.stringify(logs);assert.equal(text.includes(secret),false);assert.equal(text.includes(encodeURIComponent(secret)),false);assert.equal(text.includes('https://provider.test'),false);
});
test('diagnostics tolerate absent/nonstring messages and bound response text without changing passenger errors',async()=>{
 for(const message of [undefined,{private:'ignored'},'x'.repeat(1000)]){
  const logs=[],get=await handler(async()=>Response.json({header:{resultCode:'01',resultMsg:message}}),'fixture',logs);
  assert.equal((await get(req('station=0154&toCode=0202'))).status,422);assert.ok(logs[0][1].upstreamMessage.length<=300);
 }
});

test('gateway envelopes expose only sanitized diagnostic fields in server logs',async()=>{
 const logs=[],secret='fixture-secret+/%';
 const get=await handler(async()=>Response.json({response:{header:{resultCode:'22',resultMsg:'LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR '+secret}},serviceKey:secret,body:{privateText:'must-not-log',rows:[{message:'must-not-log-array'}]}}),secret,logs);
 const response=await get(req('station=0154&toCode=0202'));
 assert.equal(response.status,422);assert.equal((await response.json()).code,'METRO_UNKNOWN');
 const diagnostic=logs[0][1];
 assert.ok(diagnostic.gatewayFields.some(x=>x.path==='response.header.resultCode'&&x.value==='22'));
 assert.ok(diagnostic.gatewayFields.some(x=>x.value.includes('LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR')));
 const text=JSON.stringify(logs);assert.equal(text.includes(secret),false);assert.equal(text.includes('must-not-log'),false);
 assert.ok(diagnostic.gatewayFields.length<=15);assert.ok(diagnostic.responseShape.length<=30);
});

test('empty or missing paths retry sequentially and stop as soon as a valid route arrives',async()=>{
 const seen=[],info=[],signals=[];
 const get=await handler(async(url,options)=>{
  const q=new URL(url).searchParams;
  seen.push([q.get('dptreStn'),q.get('arvlStn'),q.get('searchType'),q.get('schInclYn')]);
  signals.push(options.signal);
  if(seen.length===1)return Response.json({header:{resultCode:'00'},body:{paths:[]}});
  if(seen.length===2)return Response.json({header:{resultCode:'00'},body:{}});
  return Response.json(body());
 },'fixture',[],info);
 const response=await get(req('station=0152&toCode=0222&mode=distance'));
 assert.equal(response.status,200);assert.equal((await response.json()).route.destination,'강남');
 assert.equal(seen.length,3);assert.ok(seen.every(x=>JSON.stringify(x)===JSON.stringify(['0152','0222','distance','Y'])));
 assert.equal(new Set(signals).size,3);
 assert.deepEqual(info.filter(x=>x[0]==='[official-route-retry]').map(x=>x[1].delayMs),[300,500]);
 assert.equal(info.at(-1)[1].attempts,3);
});
test('persistent empty paths return the existing localized error after at most five calls',async()=>{
 let calls=0;const info=[];
 const get=await handler(async()=>{calls++;return Response.json({header:{resultCode:'0'},body:{paths:[]}});},'fixture',[],info);
 const response=await get(req('station=0152&toCode=0222'));
 assert.equal(response.status,422);assert.equal((await response.json()).code,'PARSE_ROUTE');
 assert.equal(calls,5);assert.deepEqual(info.filter(x=>x[0]==='[official-route-retry]').map(x=>x[1].delayMs),[300,500,700,1000]);
 assert.equal(info.at(-1)[1].attempts,5);
});
test('temporary 99 and HTTP 503 retry but invalid requests, authentication and quotas do not',async()=>{
 let calls=0;
 const get=await handler(async()=>{calls++;if(calls===1)return Response.json({header:{resultCode:'99'}});if(calls===2)return new Response('',{status:503});return Response.json(body());});
 assert.equal((await get(req('station=0152&toCode=0222'))).status,200);assert.equal(calls,3);
 for(const code of ['01','10','11','22']){
  let n=0;const get=await handler(async()=>{n++;return Response.json({header:{resultCode:code}});});
  assert.equal((await get(req('station=0152&toCode=0222'))).status,422);assert.equal(n,1);
 }
 for(const status of [401,403,429]){
  let n=0;const get=await handler(async()=>{n++;return new Response('',{status});});
  assert.equal((await get(req('station=0152&toCode=0222'))).status,502);assert.equal(n,1);
 }
});
test('one global 15000ms timeout is shared and prevents retries after the deadline',async()=>{
 let calls=0;const timeoutCalls=[];
 const shortened={timeout(ms){timeoutCalls.push(ms);return AbortSignal.timeout(ms===15000?30:2000);},any:AbortSignal.any.bind(AbortSignal)};
 const get=await handler(async()=>{calls++;return Response.json({header:{resultCode:'00'},body:{paths:[]}});},'fixture',[],[],shortened);
 const response=await get(req('station=0152&toCode=0222'));assert.equal(response.status,422);assert.equal(calls,1);assert.deepEqual(timeoutCalls,[15000,2000]);
});
function stalled(signal) {
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('test timed out without abort')),1000);
  const abort=()=>{clearTimeout(timer);reject(signal.reason);};
  if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
 });
}
function fastAttemptTimeouts(calls){
 return {timeout(ms){calls.push(ms);return AbortSignal.timeout(ms===2000?25:ms);},any:AbortSignal.any.bind(AbortSignal)};
}
test('a stalled first request is aborted and the next attempt gets a fresh signal',async()=>{
 let calls=0;const signals=[],timeouts=[],info=[];
 const get=await handler(async(url,{signal})=>{signals.push(signal);if(++calls===1)return stalled(signal);return Response.json(body());},'fixture',[],info,fastAttemptTimeouts(timeouts));
 const response=await get(req('station=0152&toCode=0222'));
 assert.equal(response.status,200);assert.equal(calls,2);assert.equal(signals[0].aborted,true);assert.equal(signals[1].aborted,false);
 assert.deepEqual(timeouts,[15000,2000,2000]);
 assert.equal(info.find(x=>x[0]==='[official-route-retry]')[1].reason,'UPSTREAM_TIMEOUT');
});
test('a response body that stalls also triggers a retry with a fresh signal',async()=>{
 let calls=0;const timeouts=[],info=[];
 const get=await handler(async(url,{signal})=>++calls===1?{ok:true,json:()=>stalled(signal)}:Response.json(body()),'fixture',[],info,fastAttemptTimeouts(timeouts));
 assert.equal((await get(req('station=0152&toCode=0222'))).status,200);assert.equal(calls,2);
 assert.equal(info.find(x=>x[0]==='[official-route-retry]')[1].reason,'UPSTREAM_TIMEOUT');
});
test('five stalled attempts return the existing timeout response and stop',async()=>{
 let calls=0;const timeouts=[],info=[];
 const get=await handler(async(url,{signal})=>{calls++;return stalled(signal);},'fixture',[],info,fastAttemptTimeouts(timeouts));
 const response=await get(req('station=0152&toCode=0222'));const result=await response.json();
 assert.equal(response.status,502);assert.equal(result.code,'UPSTREAM_NETWORK');assert.match(result.error,/시간이 초과/);
 assert.equal(calls,5);assert.deepEqual(timeouts,[15000,2000,2000,2000,2000,2000]);
 assert.equal(info.filter(x=>x[0]==='[official-route-retry]'&&x[1].reason==='UPSTREAM_TIMEOUT').length,4);
});
test('client cancellation during a stalled request never starts a new attempt',async()=>{
 let calls=0;const controller=new AbortController();
 const get=await handler(async(url,{signal})=>{calls++;setTimeout(()=>controller.abort(),20);return stalled(signal);});
 const response=await get({...req('station=0152&toCode=0222'),signal:controller.signal});
 assert.equal(response.status,502);assert.equal(calls,1);
});
test('malformed JSON is still a permanent error rather than a timeout retry',async()=>{
 let calls=0;const get=await handler(async()=>{calls++;return new Response('invalid json');});
 const response=await get(req('station=0152&toCode=0222'));
 assert.equal(response.status,502);assert.equal((await response.json()).code,'INVALID_JSON');assert.equal(calls,1);
});
test('client cancellation stops pending retries',async()=>{
 let calls=0;const controller=new AbortController();
 const get=await handler(async()=>{calls++;setTimeout(()=>controller.abort(),20);return Response.json({header:{resultCode:'00'},body:{paths:[]}});});
 const response=await get({...req('station=0152&toCode=0222'),signal:controller.signal});
 assert.equal(response.status,422);assert.equal(calls,1);
});
