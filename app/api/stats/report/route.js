import { NextResponse } from "next/server";
import { authorized, supabase } from "../../../lib/stats-server";

import { isFacilityContext } from "../../../lib/facility-stat";
import { UI_ACTION_LABELS } from "../../../lib/ui-action-stat";
import { visitorSummaries } from "../../../lib/visitor-stats";
const isFunctionalEvent = (e) => ["quick_menu","ai_question","route_search","feedback","gate_action","ui_action"].includes(e.event_type);
const eventTime = e => e.occurred_at || e.created_at;
const groupSessions = rows => {
    const groups = new Map();
    for (const event of rows) {
      // Legacy events have no session ID; never infer identity from country/device/time.
      const key = event.session_id || "legacy-" + event.id;
      if (!groups.has(key)) groups.set(key, {key,events:[]});
      groups.get(key).events.push(event);
    }
    return [...groups.values()].map(group=>{
      group.events.sort((a,b)=>new Date(eventTime(a))-new Date(eventTime(b)) || Number(a.id)-Number(b.id));
      group.first=group.events[0];
      group.last=group.events[group.events.length-1];
      return group;
    }).sort((a,b)=>new Date(eventTime(b.first))-new Date(eventTime(a.first)));
};
const kstDay = timestamp => new Date(Date.parse(timestamp)+9*3600000).toISOString().slice(0,10);
function summarize(rows,activity,params){
  const sessionRows=groupSessions(rows);
  const visitors=visitorSummaries(sessionRows,activity);
  const activeSessions=sessionRows.filter(g=>g.events.some(isFunctionalEvent)).length;
  const unidentified=sessionRows.filter(g=>!g.events.some(e=>e.visitor_id)).length;
  const recordFilter=params.get("records"), visitorFilter=params.get("visits")||"all";
  const visible=sessionRows.filter(group=>{
    if(recordFilter==='functional'&&!group.events.some(isFunctionalEvent)||recordFilter==='accessOnly'&&group.events.some(isFunctionalEvent))return false;
    const id=group.events.find(e=>e.visitor_id)?.visitor_id,visitor=visitors.get(id);
    return visitorFilter==='all'||visitorFilter==='repeat'&&visitor?.sessions>=2||visitorFilter==='short'&&visitor?.shortSessions>=3;
  });
  const size=[10,25,50].includes(+params.get("size"))?+params.get("size"):25;
  const index=key=>Math.max(0,parseInt(params.get(key),10)||0);
  const offset=index("page")*size;
  const groups=visible.slice(offset,offset+size).map(({key,events,first})=>({
    key,events,duration:activity[first.session_id],visitor:visitors.get(events.find(e=>e.visitor_id)?.visitor_id)
  }));
  const questionsList=rows.filter(e=>e.event_type==="ai_question").sort((a,b)=>Date.parse(eventTime(b))-Date.parse(eventTime(a)));
  const q=index("questions")*25;
    const counts={},facilities={},languages={},hours={},dates={},actions={};let visits=0,questions=0,routes=0,feedback=0,solved=0;
    for(const r of rows){
      const stamp=new Date(Date.parse(eventTime(r))+9*3600000).toISOString();
      const d=stamp.slice(0,10), h=stamp.slice(11,13);
      dates[d]=(dates[d]||0)+1; hours[h]=(hours[h]||0)+1;
      if(r.event_type==="page_view"&&r.event_name==="visit")visits++;
      if(r.event_type==="ai_question")questions++;
      if(r.event_type==="route_search"&&r.event_name==="request")routes++;
      if(r.event_type==="quick_menu"){if(r.event_name==="facility"&&isFacilityContext(r.context))facilities[r.context]=(facilities[r.context]||0)+1;else counts[r.event_name]=(counts[r.event_name]||0)+1;}
      if(r.event_type==="ui_action"&&Object.hasOwn(UI_ACTION_LABELS,r.event_name))actions[r.event_name]=(actions[r.event_name]||0)+1;
      if(r.event_type==="feedback"){feedback++;if(r.event_name==="solved")solved++;}
      if(r.event_type==="page_view"&&r.event_name==="visit"||r.event_type==="quick_menu"||r.event_type==="ai_question")languages[r.language]=(languages[r.language]||0)+1;
    }
  return {stats:{visits,questions,routes,counts,facilities,languages,hours,dates,actions,feedback,solved},
    firstDay:Object.keys(dates).sort()[0],sessions:sessionRows.length,visitorCount:visitors.size,
    activeSessions,unidentified,visibleCount:visible.length,groups,aiQuestions:questionsList.slice(q,q+25)};
}
function validDay(day){
  return /^\d{4}-\d{2}-\d{2}$/.test(day||"") && day>="0001-01-01" &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10)===day;
}

export const maxDuration = 60;
export const runtime = "nodejs";
export async function GET(request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const url = new URL(request.url);
    const visitor=url.searchParams.get("visitor");
    if(url.searchParams.has("visitor")&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(visitor||""))return NextResponse.json({error:"Invalid visitor"},{status:400});
    const paged=url.searchParams.get("format")==="summary"&&!visitor;
    const all=paged&&url.searchParams.get("period")==="all";
    const end=all?kstDay(new Date().toISOString()):url.searchParams.get("end");
    let start=all?"1970-01-01":url.searchParams.get("start");
    if(!visitor&&(!validDay(start)||!validDay(end)||start>end))return NextResponse.json({error:"조회 날짜를 확인해 주세요."},{status:400});
    const from = visitor?null:new Date(start + "T00:00:00+09:00");
    const until = visitor?null:new Date(end + "T00:00:00+09:00");
    if(until)until.setUTCDate(until.getUTCDate() + 1);
    if (!visitor && (!Number.isFinite(+from) || !Number.isFinite(+until) || (!paged && (+until - +from) / 86400000 > 93))) return NextResponse.json({ error: "Maximum 93 days" }, { status: 400 });
    // PostgREST pages are limited; request in batches to avoid truncating results.
    const rows = [];
    for (let offset = 0; paged || visitor || offset < 100000; offset += 1000) {
      const params = new URLSearchParams({ select: "id,session_id,visitor_id,created_at,event_type,event_name,language,country,ip_region,device_type,os_type,browser,context,occurred_at,question", order: "created_at.asc,id.asc", limit: "1000", offset: String(offset) });
      if(visitor)params.set("visitor_id","eq."+visitor);
      else params.set("or","(and(occurred_at.gte." + from.toISOString() + ",occurred_at.lt." + until.toISOString() + "),and(occurred_at.is.null,created_at.gte." + from.toISOString() + ",created_at.lt." + until.toISOString() + "))");
      const response = await supabase("chatbot_events?" + params);
      const batch = await response.json();
      rows.push(...batch);
      if (batch.length < 1000) break;
    }
    if(all)start=rows.reduce((min,r)=>{const d=kstDay(eventTime(r));return d<min?d:min;},end);
    const activity={};
    const sessionIds=[...new Set(rows.map(r=>r.session_id).filter(Boolean))];
    async function loadActivity(i){
      if(visitor){
        for(let offset=0;;offset+=1000){
          const params=new URLSearchParams({select:"page_id,session_id,visible_ms",session_id:"in.("+sessionIds.slice(i,i+200).join(",")+")",order:"page_id.asc",limit:"1000",offset:String(offset)});
          const response=await supabase("chatbot_session_activity?"+params);
          const batch=await response.json();
          for(const item of batch)activity[item.session_id]=(activity[item.session_id]||0)+Number(item.visible_ms);
          if(batch.length<1000)break;
        }
      }else{
      const response=await supabase("rpc/get_chatbot_activity_range",{method:"POST",body:JSON.stringify({p_sessions:sessionIds.slice(i,i+200),p_start:start,p_end:end})});
      for(const item of await response.json()) activity[item.session_id]=Number(item.visible_ms);
      }
    }
    for(let i=0;i<sessionIds.length;i+=800){
      await Promise.all([0,200,400,600].filter(n=>i+n<sessionIds.length).map(n=>loadActivity(i+n)));
    }
    // Apply the threshold once per session, before counting visitors, events and pages.
    // An absent measurement is different from a measured zero.
    // Older open tabs still send excludeShort for their one-second filter.
    const minMs=url.searchParams.get("excludeZero")==="1"?1:
      url.searchParams.get("excludeShort")==="1"?1000:0;
    const excludeMissing=url.searchParams.get("excludeMissing")==="1";
    const included=rows.filter(({session_id:id})=>{
      const ms=id?activity[id]:null;
      if(ms==null)return !excludeMissing;
      return ms>=minMs;
    });
    if(minMs && visitor){
      for(const id of sessionIds){
        if(activity[id]!=null && activity[id]<minMs) delete activity[id];
      }
    }
    return NextResponse.json(paged?{...summarize(included,activity,url.searchParams),start,end}:{ rows:included, activity }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("[stats/report]", error);
    const message = String(error?.message || "");
    const detail = message.includes("not configured") ? "환경변수 설정을 확인해 주세요." : message.match(/request failed: (\d+)/)?.[1] ? "Supabase 응답 코드: " + message.match(/request failed: (\d+)/)[1] : "서버 로그에서 [stats/report] 오류를 확인해 주세요.";
    return NextResponse.json({ error: "통계 조회 실패. " + detail }, { status: 503 });
  }
}
