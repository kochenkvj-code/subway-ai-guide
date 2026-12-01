const {chromium}=require('playwright'),{spawn}=require('node:child_process'),http=require('node:http'),assert=require('node:assert/strict');
(async()=>{
 const events=[],errors=[],attempts=[];const base='http://localhost:3196';
 const id='22222222-2222-4222-8222-222222222222';
 const room={id,stationCode:'0154',staffLang:'ko',guestLang:'ja',guestJoined:true,messageCount:0,expiresAt:new Date(Date.now()+1800000).toISOString()};
 let createFails=true,sendFails=true;const messages=[];
 const db=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');let raw='';for await(const chunk of req)raw+=chunk;res.setHeader('Content-Type','application/json');
  if(u.pathname.endsWith('/chatbot_events')){
   if(req.method==='POST'){const item=JSON.parse(raw);attempts.push(item);if(!events.some(e=>e.event_id===item.event_id))events.push({...item,id:events.length+1,created_at:new Date().toISOString()});res.statusCode=204;return res.end();}
   const visitor=u.searchParams.get('visitor_id')?.slice(3);return res.end(JSON.stringify(visitor?events.filter(e=>e.visitor_id===visitor):events));
  }
  return res.end('[]');
 });await new Promise(r=>db.listen(4326,'127.0.0.1',r));
 const server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--port','3196'],{env:{...process.env,SUPABASE_URL:'http://127.0.0.1:4326',SUPABASE_SECRET_KEY:'fixture-only',STATS_ADMIN_PASSWORD:'fixture-only',INTERPRETER_MODE:'trial'}});
 let output='',browser;server.stdout.on('data',d=>output+=d);server.stderr.on('data',d=>output+=d);
 const actions=()=>events.filter(e=>e.event_type==='ui_action');
 try{
  for(let i=0;i<100&&!output.includes('Ready');i++)await new Promise(r=>setTimeout(r,100));assert.ok(output.includes('Ready'),output);
  browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});const context=await browser.newContext({locale:'ko-KR',viewport:{width:390,height:844}});
  await context.route('**/api/interpreter-test**',async r=>{
   const req=r.request(),u=new URL(req.url());if(u.searchParams.has('realtime'))return r.fulfill({status:503,json:{ok:false,error:'realtime-unavailable'}});
   const b=req.method()==='POST'?req.postDataJSON():{};
   if(b.action==='create')return createFails?r.fulfill({status:503,json:{ok:false,error:'temporarily-unavailable'}}):r.fulfill({json:{ok:true,room:{...room,role:'staff'},token:'staff-fixture-token',invite:'i'.repeat(43)}});
   if(b.action==='send'){
    if(sendFails)return r.fulfill({status:502,json:{ok:false,error:'translation-unavailable'}});
    messages.push({id:b.requestId,sender:'staff',type:'text',original:b.text,translated:'翻訳 PRIVATE',sourceLang:'ko',targetLang:'ja'});return r.fulfill({json:{ok:true}});
   }
   return r.fulfill({json:{ok:true,room:{...room,role:'staff'},messages}});
  });
  const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));
  await p.goto(base+'/?station=0154&lang=ko');await p.locator('.v2-interpreter-entry').click();await p.locator('.it-start').waitFor();
  await p.waitForFunction(()=>!document.querySelector('.it-primary').disabled);
  assert.equal(actions().filter(e=>e.event_name==='interpreter_open').length,1,'entry click survives navigation');
  await p.getByRole('button',{name:'통역 시작',exact:false}).click();await p.locator('.it-error').waitFor();assert.equal(actions().length,1,'failed create is not usage');
  createFails=false;const created=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/stats/event'&&r.request().postDataJSON()?.event_name==='interpreter_room_created');await p.getByRole('button',{name:'통역 시작',exact:false}).click();await p.locator('.it-chat').waitFor();await created;
  assert.equal(actions().filter(e=>e.event_name==='interpreter_room_created').length,1);assert.equal(actions().length,2);
  await p.locator('textarea').fill('PRIVATE failed text');await p.locator('.it-submit').click();await p.locator('.it-outbox button').waitFor();assert.equal(actions().length,2,'failed translation is not conversation');
  // A passenger's first successful text, observed by the creator, starts usage.
  messages.push({id:'guidance',sender:'staff',type:'menu',payload:{menu:'fares'},original:'PRIVATE',translated:'PRIVATE'});
  await p.reload();await p.locator('.it-chat').waitFor();await p.waitForTimeout(150);assert.equal(actions().length,2,'guidance does not count');
  messages.push({id:'guest-first',sender:'guest',type:'text',original:'PRIVATE Japanese',translated:'PRIVATE Korean',sourceLang:'ja',targetLang:'ko'});
  const started=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/stats/event'&&r.request().postDataJSON()?.event_name==='interpreter_conversation_started');await p.reload();await started;
  assert.equal(actions().length,3);assert.equal(actions()[2].event_id,id);
  await p.reload();await p.locator('.it-chat').waitFor();await p.waitForTimeout(200);assert.equal(actions().length,3,'reload is deduplicated by the real stats API event_id');
  const guest=await browser.newContext({locale:'ja-JP'});await guest.addInitScript(({id})=>sessionStorage.setItem('metro-interpreter-test-v1',JSON.stringify({room:id,token:'guest-fixture-token',role:'guest',stationCode:'0154',lang:'ja'})),{id});
  const g=await guest.newPage();await g.route('**/api/interpreter-test**',r=>new URL(r.request().url()).searchParams.has('realtime')?r.fulfill({status:503,json:{ok:false}}):r.fulfill({json:{ok:true,room:{...room,role:'guest'},messages}}));await g.goto(base+'/interpreter-test');await g.locator('.it-chat').waitFor();await g.waitForTimeout(200);assert.equal(actions().length,3,'guest never records another conversation');
  assert.ok(attempts.every(e=>!JSON.stringify(e).includes('PRIVATE')));assert.ok(actions().every(e=>e.visitor_id&&e.visitor_id===actions()[0].visitor_id));
  const admin=await context.newPage();await admin.request.post(base+'/api/stats/auth',{data:{password:'fixture-only'}});await admin.goto(base+'/admin/stats');
  const summary=admin.getByRole('region',{name:'세부 기능 이용 통계'});for(const label of ['통역 버튼 진입','통역 시작 · 방 생성 성공','통역 실제 대화 시작'])await summary.getByText(label,{exact:true}).waitFor();
  const history=admin.getByRole('region',{name:'접속·이용 기록 목록'});await history.locator('button[title^="'+actions()[0].visitor_id+'"]').first().click();for(const label of ['통역 버튼 진입','통역 시작 · 방 생성 성공','통역 실제 대화 시작'])await history.getByText(label,{exact:true}).waitFor();
  assert.equal(events.filter(e=>e.event_type==='quick_menu').length,0);assert.deepEqual(errors,[]);
  console.log('PASS real stats API and fixture DB: three stages, failed create/send excluded, guest-first conversation, guidance excluded, reload deduplication, no guest duplication, no chat text, summary and visitor history. No production data written.');
 }finally{await browser?.close();server.kill();db.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
