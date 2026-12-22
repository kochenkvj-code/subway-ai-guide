"use client";
import { useEffect, useMemo, useState } from "react";
import { ANALYTICS_EXCLUDED_KEY } from "../../lib/analytics-preference";
import { FACILITY_LABELS, isFacilityContext } from "../../lib/facility-stat";
import {UI_ACTION_LABELS} from "../../lib/ui-action-stat";
import {visitorSummaries} from "../../lib/visitor-stats";
import { getStationByCode } from "../../lib/station-master";

const KST = "Asia/Seoul";
const today = () => new Date(Date.now()+9*3600000).toISOString().slice(0,10);
const startOf = (date, days) => { const d = new Date(date + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0,10); };
const shiftDate = (date, delta) => { const d = new Date(date + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0,10); };

const names = {route:"길찾기",gate:"게이트 오류",fares:"승차권·교통카드",facility:"시설안내",exchange:"환전소",nearby:"출구·관광지",staff:"고객안전실",live:"실시간 열차정보",tour:"관광지 안내",timetable:"열차 시간표",found:"습득물 검색",lost:"열차 내 유실물 찾기",feedback:"역 개선 의견"};
const langs = {ko:"한국어",en:"영어",ja:"일본어",zh:"중국어"};
const eventLabels = {ui_action:"세부 기능",page_view:"접속",quick_menu:"빠른 안내",ai_question:"AI 질문",route_search:"길찾기",language_change:"언어 변경",feedback:"피드백"};
const isFunctionalEvent = (e) => ["quick_menu","ai_question","route_search","feedback","gate_action","ui_action"].includes(e.event_type);
const gateActions = {e01:"E-01 카드 중복",e03:"E-03 하차 처리 누락",e04:"E-04 승차 처리 누락",e05:"E-05 이용시간 초과",e06:"E-06 카드 사용 불가",e14:"E-14 잔액 부족",e33:"E-33 당역 재승차",e44:"E-44 당역 재하차",opposite:"반대편 승강장",unknown:"오류 코드 모름",another:"다른 오류 선택",office:"고객안전실 위치",details_open:"오류 상세 안내 보기",location_diagram_open:"게이트 위치 그림 보기"};
const eventTime = e => e.occurred_at || e.created_at;
const baseStationLabel = context => {const code=typeof context==="string"&&context.startsWith("station:")?context.slice(8):"";const st=getStationByCode(code);return st?st.line+"호선 "+st.names.ko:null;};
const screenTime = ms => { if(ms == null)return "미측정"; if(ms===0)return "0초"; if(ms<1000)return (ms/1000).toFixed(3)+"초"; const seconds=Math.floor(ms/1000); return [seconds>=3600?Math.floor(seconds/3600)+"시간":"",seconds>=60?Math.floor(seconds%3600/60)+"분":"",seconds%60?seconds%60+"초":""].filter(Boolean).join(" "); };
const countryLabels = {KR:"한국",JP:"일본",HK:"홍콩",SG:"싱가포르",US:"미국",CN:"중국",TW:"대만"};
const timeKst = (value) => new Intl.DateTimeFormat("ko-KR",{timeZone:KST,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).format(new Date(value));
const card = {background:"#fff",border:"1px solid #dce5e9",borderRadius:14,padding:18};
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
function RecordChoices({label,name,value,choices,onChange}) {
  return <div role="group" aria-label={name}>
    <span>{label}</span>
    <div>{choices.map(([key,text])=>
      <button type="button" key={key} aria-pressed={value===key}
        onClick={()=>{if(value!==key)onChange(key);}}>{text}</button>
    )}</div>
  </div>;
}

function RangeDates({start,end,onChange,disabled}) {
  const [field,setField]=useState(null);
  const [month,setMonth]=useState(start.slice(0,7));
  const limit=today();
  const [y,m]=month.split("-").map(Number);
  const offset=new Date(Date.UTC(y,m-1,1)).getUTCDay();
  const count=new Date(Date.UTC(y,m,0)).getUTCDate();
  const move=delta=>setMonth(new Date(Date.UTC(y,m-1+delta,1)).toISOString().slice(0,7));
  const control={background:"#fff",color:"#19323a",border:"1px solid #b9cdd1",borderRadius:8,minHeight:40,padding:"6px 10px",cursor:"pointer",touchAction:"manipulation"};
  function toggle(name,value){
    setMonth(value.slice(0,7));
    setField(field===name?null:name);
  }
  function pick(value){
    onChange(field==="start"?value:(value<start?value:start),
             field==="end"?value:(value>end?value:end));
    setField(null);
  }

  return <div style={{maxWidth:"100%",minWidth:0}}>
    <div style={{display:"flex",gap:8,alignItems:"center"}}>
      {[[ "start","시작일",start ],[ "end","종료일",end ]].map(([name,label,value])=>
        <span key={name} style={{display:"inline-flex",alignItems:"center",gap:8}}>
        {name==="end"&&<span aria-hidden="true" style={{color:"#647a82"}}>~</span>}
        <button type="button" aria-label={label+" "+(disabled?"":value)} disabled={disabled} aria-expanded={field===name} onClick={()=>toggle(name,value)}
          style={{...control,borderColor:field===name?"#087f69":"#b9cdd1",fontSize:14,padding:"6px 8px"}}>
          <strong>{disabled?"…":value}</strong>
        </button></span>)}
    </div>
    {field&&<div role="group" aria-label={(field==="start"?"시작일":"종료일")+" 달력"}
      style={{marginTop:8,width:330,maxWidth:"100%",boxSizing:"border-box",border:"1px solid #c8d7d9",borderRadius:12,padding:8}}
      onKeyDown={e=>{if(e.key==="Escape")setField(null);}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:8}}>
        <button type="button" style={control} aria-label="이전 달" onClick={()=>move(-1)}>‹</button>
        <strong aria-live="polite">{y}년 {m}월</strong>
        <button type="button" style={{...control,opacity:month>=limit.slice(0,7)?0.35:1}} aria-label="다음 달" disabled={month>=limit.slice(0,7)} onClick={()=>move(1)}>›</button>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(7,minmax(0,1fr))",gap:2}}>
        {Array.from("일월화수목금토",day=><span key={day} style={{fontSize:12,textAlign:"center",padding:4,color:"#526d73"}}>{day}</span>)}
        {Array.from({length:count},(_,i)=>{
          const value=month+"-"+String(i+1).padStart(2,"0");
          const selected=value===(field==="start"?start:end);
          const future=value>limit;
          return <button type="button" key={value} aria-label={value} aria-pressed={selected} disabled={future} onClick={()=>pick(value)}
            style={{...control,gridColumnStart:i===0?offset+1:undefined,padding:0,fontSize:15,border:0,
              background:selected?"#087f69":value>=start&&value<=end?"#e1f4ef":"#fff",
              color:selected?"white":future?"#acbac0":"#19323a"}}>{i+1}</button>;
        })}
      </div>
      <div style={{display:"flex",justifyContent:"space-between",marginTop:6}}>
        <button type="button" style={control} onClick={()=>pick(limit)}>오늘</button>
        <button type="button" style={control} onClick={()=>setField(null)}>닫기</button>
      </div>
    </div>}
  </div>;
}
export default function StatsPage() {
  const [auth,setAuth] = useState(null),[password,setPassword] = useState(""),[error,setError] = useState("");
  const [analyticsExcluded,setAnalyticsExcluded] = useState(null);
  const [preferenceError,setPreferenceError] = useState("");
  useEffect(() => {
    const sync=()=>{try{setAnalyticsExcluded(localStorage.getItem(ANALYTICS_EXCLUDED_KEY)==="1");setPreferenceError("");}catch{setPreferenceError("브라우저 설정 저장소에 접근할 수 없습니다.");}};
    sync();window.addEventListener("storage",sync);
    return ()=>window.removeEventListener("storage",sync);
  },[]);
  const toggleAnalyticsExcluded=()=>{
    if(!auth || analyticsExcluded===null)return;
    try{
      const next=!analyticsExcluded;
      if(next)localStorage.setItem(ANALYTICS_EXCLUDED_KEY,"1");else localStorage.removeItem(ANALYTICS_EXCLUDED_KEY);
      if((localStorage.getItem(ANALYTICS_EXCLUDED_KEY)==="1")!==next)throw Error("Storage unavailable");
      setAnalyticsExcluded(next);setPreferenceError("");
      window.dispatchEvent(new Event("analytics-preference-change"));
    }catch{setPreferenceError("설정을 저장하지 못했습니다. 브라우저의 사이트 데이터 저장 허용 여부를 확인해 주세요.");}
  };
  const [questionPage,setQuestionPage] = useState(0);
  const [rawPage,setRawPage] = useState(0);
  const [excludeZero,setExcludeZero]=useState(true);
  const [excludeMissing,setExcludeMissing]=useState(true);
  const timeFilters={excludeZero:excludeZero?"1":"0",excludeMissing:excludeMissing?"1":"0"};
  function changeFilter(setter,value){
    setter(value);
    setRawPage(0); setQuestionPage(0);
    setReport(null); setVisitorReport(null);
  }
  const [report,setReport]=useState(null);
  const [refresh,setRefresh]=useState(0),[updatedAt,setUpdatedAt]=useState(null);
  const [pageSize,setPageSize] = useState(50);
  const [visitorFilter,setVisitorFilter]=useState("all"),[selectedVisitor,setSelectedVisitor]=useState(null);
  const [visitorReport,setVisitorReport]=useState(null),[visitorBusy,setVisitorBusy]=useState(false),[visitorError,setVisitorError]=useState("");
  const [recordFilter,setRecordFilter] = useState("functional");
  const [busy,setBusy]=useState(false);
  const [range,setRange]=useState(()=>({period:"day",start:today(),end:today()}));
  const {period,start,end}=range;
  const all=period==="all";
  const presets=[["day","오늘",1],["yesterday","어제",1],["week","최근 7일",7],["month","최근 30일",30],["all","전체 기간",0]];
  function choosePreset(key,days){
    const to=key==="yesterday"?startOf(today(),1):today();
    setRange({period:key,start:days?startOf(to,days-1):"",end:days?to:""});
  }
  function chooseDates(from,to){
    setRange({period:"custom",start:from,end:to});
  }
  function moveDay(delta){
    const next=shiftDate(start,delta);
    if(next<=today())chooseDates(next,next);
  }
  useEffect(() => { fetch("/api/stats/auth",{cache:"no-store"}).then(r=>r.json()).then(v=>setAuth(!!v.authenticated)).catch(()=>setAuth(false)); },[]);

  const invalid=!all&&(!start||!end||start>end||end>today());
  const query=new URLSearchParams({format:"summary",...timeFilters,...(all?{period:"all"}:{start,end}),
    size:String(pageSize),page:String(selectedVisitor?0:rawPage),questions:String(selectedVisitor?0:questionPage),
    records:recordFilter,visits:visitorFilter}).toString();
  useEffect(() => {
    if(!auth||invalid){setReport(null);setBusy(false);setError("");return;}
    const controller=new AbortController();
    let active=true;
    setBusy(true);setError("");setUpdatedAt(null);
    fetch("/api/stats/report?"+query,{signal:controller.signal,cache:"no-store"}).then(async r=>{if(!r.ok){const v=await r.json().catch(()=>({}));throw Error(v.error||"통계 조회에 실패했습니다.");}return r.json();}).then(v=>{if(active){setReport(v);setUpdatedAt(Date.now());}}).catch(e=>{if(active){setReport(null);setError(e.message);}}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;controller.abort();};
  },[auth,query,invalid,refresh,period]);
  useEffect(()=>{setRawPage(0);setQuestionPage(0);setSelectedVisitor(null);setReport(null);},[period,start,end]);
  useEffect(()=>{
    setVisitorReport(null);setVisitorError("");
    if(!auth||!selectedVisitor){setVisitorBusy(false);return;}
    const controller=new AbortController();setVisitorBusy(true);
    fetch("/api/stats/report?"+new URLSearchParams({visitor:selectedVisitor,...timeFilters}),{cache:"no-store",signal:controller.signal})
      .then(async response=>{const result=await response.json();if(!response.ok)throw Error(result.error||"방문 기록을 불러오지 못했습니다.");return result;})
      .then(result=>{if(!controller.signal.aborted)setVisitorReport({id:selectedVisitor,rows:result.rows||[],activity:result.activity||{}});})
      .catch(error=>{if(!controller.signal.aborted)setVisitorError(error.message);})
      .finally(()=>{if(!controller.signal.aborted)setVisitorBusy(false);});
    return()=>controller.abort();
  },[auth,selectedVisitor,refresh,excludeZero,excludeMissing]);
  const recordRows=selectedVisitor?(visitorReport?.id===selectedVisitor?visitorReport.rows:[]):[];
  const recordActivity=selectedVisitor?(visitorReport?.id===selectedVisitor?visitorReport.activity:{}):{};
  const rawSessionRows=useMemo(()=>groupSessions(recordRows),[recordRows]);
  const rawVisitors=useMemo(()=>visitorSummaries(rawSessionRows,recordActivity),[rawSessionRows,recordActivity]);
  const rawActiveSessions=selectedVisitor?rawSessionRows.filter(g=>g.events.some(isFunctionalEvent)).length:report?.activeSessions||0;
  const visitorQuestions = useMemo(()=>recordRows.filter(r=>r.event_type==="ai_question").sort((a,b)=>new Date(eventTime(b))-new Date(eventTime(a))),[recordRows]);
  const aiQuestions=selectedVisitor?visitorQuestions.slice(questionPage*25,(questionPage+1)*25):report?.aiQuestions||[];
  const questionCount=selectedVisitor?visitorQuestions.length:report?.stats.questions||0;
  const activeSessions=report?.activeSessions||0,sessions=report?.sessions||0;
  const accessOnlySessions=sessions-activeSessions,unidentified=report?.unidentified||0;

  const visibleSessions=useMemo(()=>rawSessionRows.filter(group=>{
    if(recordFilter==='functional'&&!group.events.some(isFunctionalEvent)||recordFilter==='accessOnly'&&group.events.some(isFunctionalEvent))return false;
    const id=group.events.find(e=>e.visitor_id)?.visitor_id,visitor=rawVisitors.get(id);
    if(selectedVisitor&&id!==selectedVisitor)return false;
    return visitorFilter==='all'||visitorFilter==='repeat'&&visitor?.sessions>=2||visitorFilter==='short'&&visitor?.shortSessions>=3;
  }),[rawSessionRows,recordFilter,selectedVisitor,visitorFilter,rawVisitors]);
  useEffect(()=>setRawPage(0),[visitorFilter,selectedVisitor]);
  useEffect(()=>setQuestionPage(0),[selectedVisitor]);
  const visibleCount=selectedVisitor?visibleSessions.length:report?.visibleCount||0;
  const groups=selectedVisitor?visibleSessions.slice(rawPage*pageSize,(rawPage+1)*pageSize):report?.groups||[];
  const pageCount=Math.max(1,Math.ceil(visibleCount/pageSize));
  const stats=report?.stats;

  const chart=(data,labels)=>{const entries=Object.entries(data).sort((a,b)=>labels?b[1]-a[1]:a[0].localeCompare(b[0]));const max=Math.max(1,...entries.map(x=>x[1]));return entries.length?<div style={{display:"grid",gap:10}}>{entries.map(([key,value])=><div key={key} style={{display:"grid",gridTemplateColumns:"110px 1fr 42px",alignItems:"center",gap:10,fontSize:13}}><span>{labels?.[key]||key}</span><div style={{height:12,borderRadius:8,background:"#edf4f3",overflow:"hidden"}}><div style={{height:"100%",width:(value/max*100)+"%",background:"#16836e",borderRadius:8}}/></div><strong style={{textAlign:"right"}}>{value}</strong></div>)}</div>:<p style={{color:"#7a858d"}}>해당 기간 기록이 없습니다.</p>;};
  const timeline=(data, hourly=false)=>{
    const entries=hourly?Array.from({length:24},(_,h)=>[String(h).padStart(2,"0"),data[String(h).padStart(2,"0")]||0]):Object.entries(data).sort((a,b)=>a[0].localeCompare(b[0]));
    const max=Math.max(1,...entries.map(([,n])=>n));
    return entries.length?<div style={{display:"flex",alignItems:"flex-end",overflowX:"auto",gap:4,height:145,paddingTop:14}}>{entries.map(([key,n],i)=><div key={key} title={(hourly?key+"시":key)+" · "+n+"건"} style={{flex:1,minWidth:hourly?10:32,textAlign:"center"}}><div style={{fontSize:10,color:"#526d73",height:16}}>{n||""}</div><div style={{height:Math.max(2,n/max*85),background:n?"#16836e":"#e8efee",borderRadius:"4px 4px 0 0"}}/><div style={{height:18,fontSize:10,color:"#647a82",whiteSpace:"nowrap"}}>{hourly?(i%3===0?key+"시":""):(entries.length<=7||i%5===0?key.slice(5):"")}</div></div>)}</div>:<p>해당 기간 기록이 없습니다.</p>;
  };
  const login=async(e)=>{e.preventDefault();setError("");try{const r=await fetch("/api/stats/auth",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password})});const j=await r.json();if(!r.ok)throw Error(j.error||"로그인 실패");setPassword("");setAuth(true);}catch(e){setError(e.message);}};
  const logout=async()=>{await fetch("/api/stats/auth",{method:"DELETE"});setAuth(false);setReport(null);setSelectedVisitor(null);setVisitorReport(null);};
  return <main style={{minHeight:"100dvh",background:"#f5f8f8",color:"#19323a",fontFamily:"system-ui,sans-serif",padding:"24px 14px"}}>
    <div style={{maxWidth:1360,margin:"0 auto"}}>
      <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",marginBottom:22,gap:12}}><div><h1 style={{fontSize:22,margin:0}}>지하철 AI 안내 통계</h1><p style={{color:"#667b83",fontSize:13,margin:"6px 0 0"}}>관리자 전용 · 전체 이용 기록 · 한국시간(KST) 기준</p></div>{auth&&<div style={{display:"flex",alignItems:"center",justifyContent:"flex-end",gap:8,flexWrap:"wrap"}}><button type="button" role="switch" aria-label="이 브라우저 통계 제외" aria-checked={analyticsExcluded===true} disabled={analyticsExcluded===null} onClick={toggleAnalyticsExcluded} title="켜면 이 브라우저의 Vercel 방문 분석과 자체 통계 수집을 제외합니다. 로그아웃 후에도 유지됩니다." style={{border:analyticsExcluded?"1px solid #16836e":"1px solid #ccd9da",background:analyticsExcluded?"#e7f5ee":"#fff",color:analyticsExcluded?"#087f69":"#526970",borderRadius:9,padding:10,cursor:"pointer",fontSize:12}}>이 브라우저 통계 제외 <strong>{analyticsExcluded===null?"확인 중":analyticsExcluded?"ON":"OFF"}</strong></button><a href="/?view=feedback" style={{color:"#087f69",fontSize:12}}>역 개선 의견함</a><button onClick={logout} style={{border:"1px solid #ccd9da",background:"#fff",borderRadius:9,padding:10,cursor:"pointer"}}>로그아웃</button></div>}</header>
      {auth===null?<p>인증 확인 중…</p>:!auth?<form onSubmit={login} style={{...card,maxWidth:420,margin:"60px auto"}}><h2 style={{marginTop:0,fontSize:18}}>관리자 로그인</h2><label htmlFor="stats-password">관리자 비밀번호</label><input id="stats-password" type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)} style={{display:"block",width:"100%",boxSizing:"border-box",padding:12,border:"1px solid #b9c9cc",borderRadius:9,margin:"10px 0 16px"}}/><button type="submit" style={{background:"#087f69",color:"white",border:0,borderRadius:9,padding:"11px 20px",cursor:"pointer"}}>로그인</button>{error&&<p role="alert" style={{color:"#ba3333"}}>{error}</p>}</form>:<>
        <p style={{fontSize:12,color:"#667b83",lineHeight:1.7,margin:"0 0 14px"}}>통계 제외는 현재 브라우저에만 적용되며 로그아웃 후에도 유지됩니다. 다른 기기·브라우저에서는 각각 설정해 주세요. 설정 변경 후 이미 열린 챗봇 탭은 새로고침해 주세요. 과거 기록은 삭제하지 않습니다. 화면 이용시간은 화면이 보인 시간이며, 개선 전 기록은 최초 저장일 기준으로 집계됩니다.</p>
        {preferenceError&&<p role="alert" style={{color:"#ba3333"}}>{preferenceError}</p>}
        <section style={{...card,marginBottom:14,padding:14}}>
          <div style={{display:"flex",alignItems:"flex-start",gap:12,flexWrap:"wrap"}}>
            <div role="group" aria-label="조회 기간" style={{display:"flex",flexWrap:"wrap",gap:5}}>
              {presets.map(([key,label,days])=>
                <button type="button" key={key} aria-pressed={period===key}
                  onClick={()=>choosePreset(key,days)}
                  style={{background:period===key?"#087f69":"#f4f8f8",color:period===key?"#fff":"#28434b",
                    border:"1px solid "+(period===key?"#087f69":"#dae5e6"),borderRadius:8,
                    minHeight:40,padding:"6px 10px",fontSize:14,fontWeight:600,cursor:"pointer",touchAction:"manipulation"}}>
                  {label}
                </button>)}
            </div>
            <RangeDates key={period+start+end} start={all?report?.start||today():start}
              end={all?report?.end||today():end} disabled={all&&!report} onChange={chooseDates}/>
            {!all&&start===end&&<div style={{display:"flex",gap:5}}>
              {[-1,1].map(delta=><button key={delta} type="button"
                aria-label={delta<0?"이전 날짜":"다음 날짜"} disabled={delta>0&&end>=today()}
                style={{borderRadius:8,background:"white",border:"1px solid #c8d7d9",minWidth:40,minHeight:40,fontSize:18,cursor:"pointer"}}
                onClick={()=>moveDay(delta)}>{delta<0?"‹":"›"}</button>)}
            </div>}
          </div>
          <div style={{display:"flex",gap:14,flexWrap:"wrap",alignItems:"center",marginTop:10,borderTop:"1px solid #e4eded",paddingTop:8}}>
            {[[ "0초 제외",excludeZero,setExcludeZero ],[ "미측정 제외",excludeMissing,setExcludeMissing ]].map(([label,checked,setter])=>
              <label key={label} style={{display:"inline-flex",gap:6,alignItems:"center",minHeight:40,cursor:"pointer",fontSize:14,fontWeight:600}}>
                <input type="checkbox" checked={checked} style={{width:19,height:19,accentColor:"#087f69",margin:0}}
                  onChange={e=>changeFilter(setter,e.target.checked)}/>
                {label}
              </label>)}
            <button type="button" disabled={busy||invalid} onClick={()=>setRefresh(v=>v+1)}
              style={{padding:"8px 12px",background:"#fff",border:"1px solid #c8d7d9",borderRadius:8,cursor:"pointer"}}>새로고침</button>
            <small style={{color:"#526d73"}}>화면 이용시간은 조회 기간 기준 · 마지막 갱신 {updatedAt?timeKst(updatedAt):"—"}</small>
          </div>
        </section>

        {error&&<p role="alert" style={{color:"#ba3333"}}>{error}</p>}{busy&&<p>통계 불러오는 중…</p>}
        {report&&!invalid&&<div aria-busy={busy} style={{opacity:busy?0.5:1,pointerEvents:busy?"none":"auto"}}>
        <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:12,marginBottom:14}}>{[["방문 수",report.visitorCount],["방문 세션 수",sessions],["접속 횟수",stats.visits],["실제 기능 이용 세션",activeSessions],["접속만 한 세션",accessOnlySessions],["빠른 안내",Object.values(stats.counts).reduce((a,b)=>a+b,0)],["AI 질문",stats.questions],["길찾기 검색",stats.routes]].map(([label,n])=><div key={label} style={card}><div style={{fontSize:12,color:"#647a82"}}>{label}</div><strong style={{display:"block",fontSize:28,marginTop:7}}>{n.toLocaleString()}</strong></div>)}</section>
        <p style={{fontSize:12,color:"#687c82"}}>방문 수는 브라우저 ID가 있는 신규 기록 기준이며 실제 사람 수와 다를 수 있습니다. 과거 미확인 기록은 제외합니다.</p>
        <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,440px),1fr))",gap:14}}>
          <div style={card}><h2 style={{fontSize:16,marginTop:0}}>빠른 안내 메뉴별 이용량</h2>{chart(stats.counts,names)}</div>
          <div style={card} role="region" aria-label="세부 기능 이용 통계"><h2 style={{fontSize:16,marginTop:0}}>세부 기능 이용 통계</h2>{chart(stats.actions,UI_ACTION_LABELS)}<p style={{fontSize:11,color:"#687c82",marginBottom:0}}>선택한 기간의 버튼 조작과 통역 이용을 집계합니다. 통역 시작은 방 생성 성공, 실제 대화 시작은 방별 첫 번역·전송 성공 기준입니다. 자동 선택·갱신은 제외하며, 수집 시작 전 기록은 포함되지 않습니다.</p></div>
          <div style={card}><h2 style={{fontSize:16,marginTop:0}}>시설별 안내 선택</h2>{chart(stats.facilities,FACILITY_LABELS)}<p style={{fontSize:11,color:"#687c82",marginBottom:0}}>세부 수집 시작 이후 기록입니다. 빠른 안내 메뉴 클릭 수와 별도로 집계합니다.</p></div>
          <div style={card}><h2 style={{fontSize:16,marginTop:0}}>언어별 이용 이벤트</h2>{chart(stats.languages,langs)}</div>
          <div style={card}><h2 style={{fontSize:16,marginTop:0}}>날짜별 이벤트 추이</h2>{timeline(stats.dates)}</div>
          <div style={card}><h2 style={{fontSize:16,marginTop:0}}>시간대별 이벤트 (KST)</h2>{timeline(stats.hours,true)}</div>
        </section>
        <section style={{...card,marginBottom:14}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12}}><h2 style={{fontSize:17}}>AI 질문 기록 · {questionCount}건</h2><div><button disabled={questionPage===0} onClick={()=>setQuestionPage(p=>p-1)}>이전</button> {questionPage+1} / {Math.max(1,Math.ceil(questionCount/25))} <button disabled={(questionPage+1)*25>=questionCount} onClick={()=>setQuestionPage(p=>p+1)}>다음</button></div></div>
          <p style={{fontSize:12,color:"#687c82"}}>{selectedVisitor?"선택한 방문의 전체 기간":"위 조회 기간 기준"} · 최신순 · 질문 시각(KST) · 과거 질문 원문은 복구할 수 없습니다.</p>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:12,textAlign:"left"}}><thead><tr><th>질문 시각 (KST)</th><th>언어 / 세션</th><th>질문 내용</th></tr></thead><tbody>{aiQuestions.map(q=><tr key={q.id}><td style={{padding:"8px 4px",whiteSpace:"nowrap",verticalAlign:"top"}}>{timeKst(eventTime(q))}</td><td style={{padding:8,verticalAlign:"top"}}>{langs[q.language]||q.language}<br/>{q.session_id?.slice(0,8)||"미확인"}</td><td style={{padding:8,whiteSpace:"pre-wrap",overflowWrap:"anywhere",borderBottom:"1px solid #edf1f2"}}>{q.question||"내용 미수집 (기존 기록)"}</td></tr>)}</tbody></table>{!questionCount&&<p>해당 기간 AI 질문이 없습니다.</p>}
        </section>
        <section style={{...card,marginTop:14}}>
          <style>{`
            .stats-row {display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px}
            .stats-options {display:grid;grid-template-columns:1.3fr 1.2fr .85fr;gap:18px;margin:16px 0 12px}
            .stats-options [role=group] {min-width:0;font-size:13px;font-weight:600;color:#415d64}
            .stats-options [role=group]>div {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3px;margin-top:6px;padding:3px;background:#edf3f4;border-radius:10px}
            .stats-options button,.stats-nav button,.stats-clear {appearance:none;touch-action:manipulation;min-height:40px;border-radius:8px;cursor:pointer;font:600 13px/1.35 system-ui,sans-serif;color:#36535a;word-break:keep-all}
            .stats-options button {border:0;padding:4px 2px;background:transparent}
            .stats-options button[aria-pressed=true] {background:#087f69;color:white}
            .stats-nav {display:flex;align-items:center;gap:10px;font-size:13px;font-variant-numeric:tabular-nums}
            .stats-nav button,.stats-clear {padding:6px 14px;border:1px solid #cadcde;background:white}
            .stats-nav button:disabled {opacity:.42;cursor:default}
            .stats-clear {background:#e7f5ef;color:#086b58;border-color:#c5e5da}
            @media(max-width:980px){
              .stats-options {grid-template-columns:1fr;gap:8px}
              .stats-options [role=group] {display:grid;grid-template-columns:60px minmax(0,1fr);align-items:center}
              .stats-options [role=group]>div {margin:0}
            }
            @media(max-width:530px){
              .stats-options [role=group] {grid-template-columns:36px minmax(0,1fr)}
              .stats-options button {font-size:12px;min-height:42px}
            }
          `}</style>
          <div className="stats-row">
            <h2 style={{fontSize:17,margin:0}}>접속·이용 기록</h2>
            {selectedVisitor&&<button className="stats-clear" type="button" onClick={()=>setSelectedVisitor(null)}>방문 {selectedVisitor.slice(0,8)} 필터 해제 ×</button>}
          </div>
          <p style={{fontSize:13,color:"#526d73",margin:"6px 0 0"}}>{selectedVisitor?"선택한 방문의 전체 기간":"조회 기간 내"} · 전체 {(selectedVisitor?rawSessionRows.length:sessions).toLocaleString()}개 세션 · 기능 이용 {rawActiveSessions.toLocaleString()}개</p>
          <div className="stats-options">
            <RecordChoices label="기록" name="기록 필터" value={recordFilter}
              choices={[["all","전체 기록"],["functional","기능 이용만"],["accessOnly","접속·언어 변경만"]]}
              onChange={value=>{setRecordFilter(value);setRawPage(0);}}/>
            <RecordChoices label="방문" name="방문 필터" value={visitorFilter}
              choices={[["all","전체 방문"],["repeat","재방문"],["short","짧은 반복 접속"]]}
              onChange={value=>{setVisitorFilter(value);setRawPage(0);}}/>
            <RecordChoices label="표시" name="페이지당 기록 수" value={pageSize}
              choices={[[10,"10개"],[25,"25개"],[50,"50개"]]}
              onChange={value=>{setPageSize(value);setRawPage(0);}}/>
          </div>
          {selectedVisitor&&<p style={{fontSize:12,color:"#285d52"}}>이 방문 ID의 전체 기간 기록에 위 시간 필터를 적용합니다. 상단 통계·차트는 선택한 날짜 기준입니다.</p>}
          <div className="stats-row" style={{borderTop:"1px solid #e3eaed",paddingTop:12,marginBottom:10}}>
            <span style={{fontSize:13,color:"#526d73"}}><strong style={{color:"#087f69"}}>목록 {visibleCount.toLocaleString()}개</strong> · 최근 접속순</span>
            <div className="stats-nav" role="group" aria-label="기록 페이지 이동">
              <button type="button" disabled={rawPage===0} onClick={()=>setRawPage(p=>Math.max(0,p-1))}>이전</button>
              <span aria-live="polite">{rawPage+1} / {pageCount}</span>
              <button type="button" disabled={rawPage>=pageCount-1} onClick={()=>setRawPage(p=>Math.min(pageCount-1,p+1))}>다음</button>
            </div>
          </div>
          {selectedVisitor&&<p style={{fontSize:12,color:'#285d52'}}>상단 날짜 조건과 관계없이 이 방문 ID의 전체 기간 기록에 위 시간 필터를 적용합니다. 상단 통계·차트는 선택한 날짜 기준입니다.</p>}
          {selectedVisitor&&visitorBusy&&<p role="status">방문 ID의 전체 기간 기록을 불러오는 중…</p>}
          {selectedVisitor&&visitorError&&<p role="alert">{visitorError}</p>}
          <div role="region" aria-label="접속·이용 기록 목록" tabIndex={0} style={{border:"1px solid #e3eaed",borderRadius:10,overflowX:"auto"}}>
            <table style={{width:"100%",borderCollapse:"separate",borderSpacing:0,fontSize:12,textAlign:"left"}}>
              <thead><tr>{["접속시간 (KST)","국가","접속지역","기기 / 환경","활동 내역 (시간순)"].map(h=><th key={h} style={{padding:"10px 9px",borderBottom:"1px solid #dce5e9",color:"#61777f",whiteSpace:"nowrap",background:"#f1f6f6"}}>{h}</th>)}</tr></thead>
              <tbody>{groups.map((group,rowIndex)=>{
                const r=group.events[0];const visitorId=group.events.find(e=>e.visitor_id)?.visitor_id;const visitor=selectedVisitor?rawVisitors.get(visitorId):group.visitor;
                const functional = group.events.some(isFunctionalEvent);
                return <tr key={group.key} style={{background:rowIndex%2?"#f8fbfb":"#fff"}}>
                  <td style={{padding:"7px 9px",borderBottom:"1px solid #edf1f2",whiteSpace:"nowrap",verticalAlign:"top"}}>{timeKst(eventTime(r))} <span style={{fontSize:10,color:functional?"#087f69":"#8b9398"}}>· {functional?"기능 이용":"접속만"}</span><div style={{color:"#819096",marginTop:3,fontSize:11}}>{visitorId?<><button type="button" title={visitorId+' · 클릭하면 이 방문의 전체 기간 기록 표시'} onClick={()=>{setVisitorFilter('all');setRecordFilter('all');setSelectedVisitor(visitorId);}} style={{border:'1px solid #bfd8cd',borderRadius:5,background:'#eef6f1',color:'#285d43',fontSize:11,cursor:'pointer'}}>방문 {visitorId.slice(0,8)}</button><span> · {selectedVisitor?"전체 기간":"조회 기간"} {visitor?.sessions||0}개 세션</span><br/></>:<>방문 미확인<br/></>}{r.session_id?"세션 "+r.session_id.slice(0,8):"이전 기록"} · {group.events.length}개 활동 · 화면 이용 {screenTime(selectedVisitor?recordActivity[r.session_id]:group.duration)}</div></td>
                  <td style={{padding:"7px 9px",borderBottom:"1px solid #edf1f2",whiteSpace:"nowrap",verticalAlign:"top"}}>{countryLabels[r.country]||r.country||"미확인"}</td>
                  <td style={{padding:"7px 9px",borderBottom:"1px solid #edf1f2",whiteSpace:"nowrap",verticalAlign:"top"}} title="IP 기반 추정 위치 · 실제 접속 위치와 다를 수 있습니다.">{group.events.find(e=>e.ip_region)?.ip_region||"미확인"}</td>
                  <td style={{padding:"7px 9px",borderBottom:"1px solid #edf1f2",whiteSpace:"nowrap",verticalAlign:"top"}}>{r.device_type||"미확인"}<div style={{color:"#819096",marginTop:4,whiteSpace:"nowrap"}}>{[r.os_type,r.browser].filter(Boolean).join(" · ")||"미확인"}</div></td>
                  <td style={{padding:"7px 9px",borderBottom:"1px solid #edf1f2",minWidth:180,verticalAlign:"top"}}>
                    <div style={{display:"flex",flexWrap:"wrap",gap:3}}>{group.events.map((e,i)=>{
                      const stationLabel=baseStationLabel(e.context);
                      const action=e.event_type==="page_view"?(e.event_name==="station_change"?"기준역 변경":"접속")+(stationLabel?": "+stationLabel:"")+" · "+(langs[e.language]||e.language||"언어 미확인"):
                        e.event_type==="ui_action"?(UI_ACTION_LABELS[e.event_name]||e.event_name)+(e.event_name==="menu_qr_open"&&e.context?" · "+({home:"메인 화면",chat:"AI 질문",...names}[e.context]||e.context):""):
                        e.event_type==="gate_action"?(gateActions[e.event_name]||e.event_name):
                        e.event_type==="quick_menu"?(e.event_name==="facility"&&isFacilityContext(e.context)?"시설: "+FACILITY_LABELS[e.context]:(names[e.event_name]||e.event_name)):
                        e.event_type==="language_change"?"언어: "+(langs[e.event_name]||e.event_name):
                        e.event_type==="route_search"?(e.event_name==="request"?(e.question?"길찾기: "+e.question:"길찾기: 요청"):"길찾기: "+({success:"성공",failure:"실패"}[e.event_name]||e.event_name)):
                        e.event_type==="feedback"?"피드백: "+({solved:"해결됨",not_solved:"미해결"}[e.event_name]||e.event_name):eventLabels[e.event_type]||e.event_type;
                      const contextLabel=e.event_type==="feedback"&&e.context?.startsWith("gate_")?gateActions[e.context.slice(5)]:e.event_type==="feedback"&&isFacilityContext(e.context)?FACILITY_LABELS[e.context]:null;
                      return <span key={e.id||i} title={timeKst(eventTime(e))+" · "+(langs[e.language]||e.language)} style={{display:"inline-block",background:"#eef5f3",color:"#285d52",borderRadius:6,padding:"2px 5px",whiteSpace:"nowrap",fontSize:11}}>{contextLabel?contextLabel+" · ":""}{action}</span>;
                    })}</div>
                  </td>
                </tr>;
              })}</tbody>
            </table>
            {!groups.length&&!(selectedVisitor&&visitorBusy)&&!visitorError&&<p style={{color:"#7a858d",fontSize:13}}>선택한 조건에 해당하는 기록이 없습니다.</p>}
          </div>
          <p style={{fontSize:12,color:"#687c82",lineHeight:1.6,marginBottom:0}}>기록·방문·표시 설정은 이 목록에만 적용됩니다. 같은 브라우저에서 {selectedVisitor?"전체 기간":"조회 기간 내"} 세션이 2개 이상이면 재방문, 15초 이하 세션이 3개 이상이면 짧은 반복 접속으로 표시합니다. 반복 접속만으로 이상 여부를 판단할 수 없습니다. 방문 ID가 없는 세션 {unidentified}개는 방문 수와 재방문·짧은 반복 접속 집계에서 제외합니다. 화면 이용시간은 수집 시작 이후 같은 세션에서 화면이 보였던 누적 시간입니다. 화면 잠금·다른 앱이나 탭으로 이동한 시간은 제외하며, 실제로 읽었는지까지 확인하지는 않습니다. 약 15초마다 저장하며 갑작스러운 종료나 통신 실패 시 일부 누락될 수 있습니다. 이전 기록은 미측정으로 표시합니다. 국가와 접속지역은 접속 IP 기반 추정치이며 실제 위치나 국적을 보장하지 않습니다. 과거 기록 및 위치정보가 없는 기록의 접속지역은 미확인으로 표시합니다. 질문 내용은 서비스 개선을 위해 저장되며 관리자만 조회합니다. 같은 브라우저의 여러 탭은 세션을 공유하며 30분간 활동이 없으면 새 세션이 시작됩니다. 과거 기록은 세션 ID가 없어 개별 표시됩니다. 이름·IP·기기 고유식별자는 저장하지 않습니다.</p>
        </section>
        <p style={{color:"#687c82",fontSize:12,lineHeight:1.7}}>접속 횟수는 페이지 로드 기준이며 순 방문 수가 아닙니다. 실제 기능 이용 세션은 빠른 안내·게이트 세부 동작·AI 질문·길찾기 검색·피드백 이벤트가 하나 이상 있는 세션이며, 단순 접속과 언어 변경만 있는 세션은 제외합니다. 세션 수는 실제 사람 수가 아니며, 세션 ID가 없는 과거 기록은 이벤트별로 개별 집계됩니다. 날짜·시간 차트는 수집된 전체 이벤트 수입니다. 실제 문의 감소나 해결률을 의미하지 않습니다. 통계는 수집 기능 배포 이후부터 기록됩니다.</p>
        </div>}
      </>}
    </div>
  </main>;
}
