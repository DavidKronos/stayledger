import { api, isMockMode } from './api/client.js';
import { isIsoDate as isDate, todayIso, toDayNumber as toNum, toIsoDate as toIso } from './lib/dates.js';
import { formatMoney } from './lib/money.js';
import { deriveBookings } from './state/selectors.js';

(function(){
'use strict';

var DAY=864e5, DAYW=40, BAR_H=26, GAP=6, WIN=28;
var PLAT={
  airbnb:{name:'Airbnb',cls:'abnb',hint:'e.g. HM4Q7X2K9A'},
  booking:{name:'Booking.com',cls:'bkg',hint:'e.g. 3471920856'}
};
var STATUS={confirmed:'Confirmed',pending:'Pending',cancelled:'Cancelled'};
var CUR={INR:'en-IN',USD:'en-US',EUR:'en-IE',GBP:'en-GB',AED:'en-AE'};

function $(s,r){return (r||document).querySelector(s)}
function $$(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function fmtD(iso,o){return new Date(toNum(iso)*DAY).toLocaleDateString('en-GB',Object.assign({timeZone:'UTC'},o))}
function dShort(iso){return fmtD(iso,{day:'numeric',month:'short'})}
function range(a,b){return dShort(a)+' – '+dShort(b)}
function nightsOf(b){return toNum(b.checkOut)-toNum(b.checkIn)}
function plural(n,w){return n+' '+w+(n===1?'':'s')}
function newId(p){return p+Date.now().toString(36)+Math.random().toString(36).slice(2,6)}

var S={
  mode:'loading', listings:[], bookings:[], currency:'INR',
  loaded:{l:false,b:false,s:false}, slow:false,
  winStart:toIso(toNum(todayIso())-3),
  filters:{q:'',platform:'all',listing:'all',status:'active',when:'upcoming'},
  drawer:null, downloads:null
};
function money(n){return formatMoney(n||0,S.currency)}
function allLoaded(){return S.loaded.l&&S.loaded.b&&S.loaded.s}
function ready(){return allLoaded()||S.slow}
function listingName(id){var l=S.listings.filter(function(x){return x.id===id})[0];return l?l.name:'Unknown listing'}

/* ---------- data normalising + storage ---------- */
function normListing(id,d){return {id:id,name:String(d.name||'Untitled listing'),area:String(d.area||''),example:!!d.example}}
function normBooking(id,d){
  return {
    id:id, listingId:String(d.listingId||''), platform:d.platform==='booking'?'booking':'airbnb',
    guest:String(d.guest||'Guest'), guests:Math.max(1,Number(d.guests)||1),
    checkIn:String(d.checkIn||''), checkOut:String(d.checkOut||''), total:Number(d.total)||0,
    currency:String(d.currency||S.currency), version:Number(d.version)||1,
    status:STATUS[d.status]?d.status:'confirmed', ref:String(d.ref||''), notes:String(d.notes||''), example:!!d.example
  };
}
function put(coll,obj){
  var arr=S[coll], i=arr.map(function(x){return x.id}).indexOf(obj.id);
  var old=i>=0?arr[i]:null, previous=arr.slice();
  if(i>=0)arr[i]=obj; else arr.push(obj);
  schedule();
  var request=coll==='listings'
    ? (old?api.updateListing(obj):api.createListing(obj))
    : (old?api.updateBooking(obj):api.createBooking(obj));
  return request.then(function(saved){
    var savedIndex=S[coll].map(function(x){return x.id}).indexOf(saved.id);
    if(savedIndex>=0)S[coll][savedIndex]=saved;
    return refreshAfterMutation();
  },function(error){
    S[coll]=previous;
    schedule();
    throw error;
  });
}
function del(coll,id){
  var previous=S[coll].slice();
  S[coll]=S[coll].filter(function(x){return x.id!==id});
  schedule();
  var request=coll==='listings'?api.deleteListing(id):api.deleteBooking(id);
  return request.then(function(){return refreshAfterMutation()},function(error){
    S[coll]=previous;
    schedule();
    throw error;
  });
}
function putCurrency(c){
  var previous=S.currency;
  S.currency=c; schedule();
  return api.updateCurrency(c).then(function(){return refreshAfterMutation()},function(error){
    S.currency=previous; schedule(); throw error;
  });
}
function errMsg(e){
  if(e&&e.code==='invalid_argument') return 'This page only lets its owner make changes.';
  if(e&&e.code==='quota_exceeded') return 'The storage limit is full. Delete some bookings and try again.';
  return (e&&e.message)?e.message:'Something went wrong. Try again.';
}

/* ---------- derived data ---------- */
function validB(b){return isDate(b.checkIn)&&isDate(b.checkOut)&&b.checkOut>b.checkIn}
function derive(){return deriveBookings(S.listings,S.bookings)}
var D=null;

/* ---------- render ---------- */
var raf=0;
function schedule(){if(raf)return;raf=requestAnimationFrame(function(){raf=0;renderAll()})}
function renderAll(){
  D=derive();
  renderHead(); renderNotices(); renderAttention(); renderSummary(); renderTimeline(); renderFilterOptions(); renderList();
}
function renderHead(){
  var n=S.bookings.filter(function(b){return b.status!=='cancelled'}).length;
  $('#headSub').textContent=ready()
    ? plural(S.listings.length,'listing')+' · '+plural(n,'booking')+' on the books'
    : 'Loading your listings and bookings…';
}
function renderNotices(){
  var parts=[];
  if(S.mode==='local') parts.push('<span>Saved on this device only. Shared storage is not available in this view.</span>');
  if(S.mode==='mock') parts.push('<span>Demo mode: changes are temporary and will reset when this page reloads.</span>');
  if(S.slow) parts.push('<span>Still connecting… your saved bookings may be out of date.</span>');
  var ex=S.bookings.some(function(b){return b.example})||S.listings.some(function(l){return l.example});
  if(ex) parts.push('<span>These are example listings and bookings.</span><button class="btn sm danger" data-act="clear-examples">Remove examples</button>');
  $('#notices').innerHTML=parts.map(function(p){return '<div class="notice">'+p+'</div>'}).join('');
}
function renderAttention(){
  var el=$('#attention'), items=[];
  D.pairs.forEach(function(p){
    var a=p[0], b=p[1];
    items.push('<li><span class="bang">!</span><div><b>Double booking on '+esc(listingName(a.listingId))+'</b><br>'+
      '<button class="linklike" data-open="'+esc(a.id)+'">'+esc(a.guest)+'</button> ('+PLAT[a.platform].name+', '+range(a.checkIn,a.checkOut)+') overlaps '+
      '<button class="linklike" data-open="'+esc(b.id)+'">'+esc(b.guest)+'</button> ('+PLAT[b.platform].name+', '+range(b.checkIn,b.checkOut)+').</div></li>');
  });
  if(D.pending) items.push('<li><span class="bang">?</span><div>'+plural(D.pending,'pending request')+' waiting for a decision. Filter the list by Pending to review '+(D.pending===1?'it':'them')+'.</div></li>');
  if(!items.length||!ready()){el.hidden=true;el.innerHTML='';return}
  el.hidden=false;
  el.className='attn';
  el.innerHTML='<h2>Needs attention</h2><ul>'+items.join('')+'</ul>';
}
function bLine(b,extra){
  var p=PLAT[b.platform];
  return '<li><button class="line" data-open="'+esc(b.id)+'"><span class="chip '+p.cls+'">'+p.name+'</span><span class="lt"><b>'+esc(b.guest)+'</b><small>'+esc(listingName(b.listingId))+' · '+plural(b.guests,'guest')+(extra||'')+'</small></span></button></li>';
}
function renderSummary(){
  var t=todayIso(), tn=toNum(t);
  if(!ready()){
    $('#today').innerHTML='<div class="state">Loading…</div>';
    $('#month').innerHTML='';
    return;
  }
  var arr=D.active.filter(function(b){return b.checkIn===t});
  var dep=D.active.filter(function(b){return b.checkOut===t});
  var inh=D.active.filter(function(b){return b.checkIn<=t&&b.checkOut>t}).reduce(function(s,b){return s+b.guests},0);
  var turn={};
  arr.forEach(function(a){if(dep.some(function(d){return d.listingId===a.listingId}))turn[a.listingId]=1});
  $('#today').innerHTML=
    '<div class="ph"><h2>Today</h2><span class="sub">'+esc(fmtD(t,{weekday:'long',day:'numeric',month:'long'}))+' · '+plural(inh,'guest')+' in house tonight</span></div>'+
    '<div class="cols2">'+
      '<div><h3>Arriving · '+arr.length+'</h3>'+(arr.length?'<ul class="lines">'+arr.map(function(b){return bLine(b,turn[b.listingId]?' · same-day turnover':'')}).join('')+'</ul>':'<div class="empty-line">No arrivals today.</div>')+'</div>'+
      '<div><h3>Leaving · '+dep.length+'</h3>'+(dep.length?'<ul class="lines">'+dep.map(function(b){return bLine(b,turn[b.listingId]?' · same-day turnover':'')}).join('')+'</ul>':'<div class="empty-line">No departures today.</div>')+'</div>'+
    '</div>';

  var t1=tn+30, occ={}, occN=0, pay={airbnb:0,booking:0};
  D.active.forEach(function(b){
    var s=Math.max(toNum(b.checkIn),tn), e=Math.min(toNum(b.checkOut),t1);
    if(e<=s) return;
    for(var n=s;n<e;n++){var k=b.listingId+':'+n;if(!occ[k]){occ[k]=1;occN++}}
    pay[b.platform]+=b.total*(e-s)/nightsOf(b);
  });
  var avail=S.listings.length*30, pct=avail?Math.round(occN/avail*100):0;
  var tot=pay.airbnb+pay.booking, pa=tot?pay.airbnb/tot*100:0, pb=tot?pay.booking/tot*100:0;
  $('#month').innerHTML=
    '<div class="ph"><h2>Next 30 days</h2></div>'+
    '<div class="occ"><b>'+pct+'%</b><span class="sub">'+occN+' of '+avail+' nights booked</span></div>'+
    '<div class="pay">Expected payout<b>'+money(tot)+'</b></div>'+
    '<div class="split" role="img" aria-label="Payout share by channel"><i class="abnb" style="width:'+pa+'%"></i><i class="bkg" style="width:'+pb+'%"></i></div>'+
    '<div class="legend-row"><span><i class="dot abnb"></i>Airbnb</span><span>'+money(pay.airbnb)+' · '+Math.round(pa)+'%</span></div>'+
    '<div class="legend-row"><span><i class="dot bkg"></i>Booking.com</span><span>'+money(pay.booking)+' · '+Math.round(pb)+'%</span></div>';
}
function renderTimeline(){
  var el=$('#timeline'), start=toNum(S.winStart), N=WIN;
  $('#tlRange').textContent=dShort(S.winStart)+' – '+dShort(toIso(start+N-1));
  if(!ready()){el.innerHTML='<div class="state">Loading your calendar…</div>';return}
  if(!S.listings.length){
    el.innerHTML='<div class="state"><p>Add your first listing to see its calendar here.</p><button class="btn primary" data-act="listings">Add a listing</button></div>';
    return;
  }
  var today=toNum(todayIso()), segs=[], i;
  for(i=0;i<N;i++){
    var iso=toIso(start+i), m=iso.slice(0,7);
    if(segs.length&&segs[segs.length-1].m===m) segs[segs.length-1].n++; else segs.push({m:m,n:1,iso:iso});
  }
  var html='<div class="tl-scroll"><div class="tl" style="--n:'+N+'">';
  html+='<div class="tr mrow"><div class="lab"></div>'+segs.map(function(s){return '<div class="mh" style="width:'+(s.n*DAYW)+'px">'+esc(fmtD(s.iso,{month:'short',year:'numeric'}))+'</div>'}).join('')+'</div>';
  html+='<div class="tr"><div class="lab"><small>Listing</small></div>';
  for(i=0;i<N;i++){
    var n=start+i, dow=new Date(n*DAY).getUTCDay(), cls=(dow===0||dow===6?' we':'')+(n===today?' td':'');
    html+='<div class="dh'+cls+'"><span>'+esc(fmtD(toIso(n),{weekday:'short'}))+'</span><b>'+new Date(n*DAY).getUTCDate()+'</b></div>';
  }
  html+='</div>';
  S.listings.forEach(function(l){
    var lanes=D.laneCount[l.id]||1, h=GAP+lanes*(BAR_H+GAP), booked={}, bars='';
    D.active.forEach(function(b){
      if(b.listingId!==l.id) return;
      var bi=toNum(b.checkIn), bo=toNum(b.checkOut);
      if(bo<=start||bi>=start+N) return;
      for(var q=Math.max(bi,start);q<Math.min(bo,start+N);q++) booked[q]=1;
      var off=bi-start, nn=bo-bi, left=(off+0.5)*DAYW+2, width=nn*DAYW-4, top=GAP+(D.lane[b.id]||0)*(BAR_H+GAP);
      var c=D.clash[b.id], p=PLAT[b.platform];
      var tip=b.guest+' · '+p.name+' · '+range(b.checkIn,b.checkOut)+' · '+plural(nn,'night')+(b.status==='pending'?' · pending':'')+(c?' · double booking':'');
      bars+='<button class="bar '+p.cls+(b.status==='pending'?' pending':'')+(c?' clash':'')+'" data-open="'+esc(b.id)+'" title="'+esc(tip)+'" aria-label="'+esc(tip)+'" style="left:'+left+'px;width:'+width+'px;top:'+top+'px">'+
        (c?'<span class="bang">!</span>':'')+'<span class="bn">'+esc(b.guest)+'</span><span class="bm">'+nn+'n</span></button>';
    });
    var cells='';
    for(i=0;i<N;i++){
      var d=start+i, w=new Date(d*DAY).getUTCDay();
      cells+='<i class="'+((w===0||w===6)?'we':'')+(d===today?' td':'')+'"></i>';
    }
    var nb=Object.keys(booked).length;
    html+='<div class="tr"><div class="lab" title="'+esc(l.name+(l.area?' · '+l.area:''))+'"><b>'+esc(l.name)+'</b><small>'+nb+' of '+N+' nights</small></div>'+
      '<div class="track" data-l="'+esc(l.id)+'" style="height:'+h+'px">'+cells+bars+'</div></div>';
  });
  html+='</div></div>';
  el.innerHTML=html;
}
function renderFilterOptions(){
  var sel=$('#flist'), cur=S.filters.listing;
  if(cur!=='all'&&!S.listings.some(function(l){return l.id===cur})){cur='all';S.filters.listing='all'}
  sel.innerHTML='<option value="all">All listings</option>'+S.listings.map(function(l){return '<option value="'+esc(l.id)+'">'+esc(l.name)+'</option>'}).join('');
  sel.value=cur;
}
function filtered(){
  var f=S.filters, t=todayIso(), q=f.q.trim().toLowerCase();
  var a=S.bookings.filter(function(b){
    if(f.platform!=='all'&&b.platform!==f.platform) return false;
    if(f.listing!=='all'&&b.listingId!==f.listing) return false;
    if(f.status==='active'&&b.status==='cancelled') return false;
    if(STATUS[f.status]&&b.status!==f.status) return false;
    if(f.when==='upcoming'&&b.checkOut<t) return false;
    if(f.when==='past'&&b.checkOut>=t) return false;
    if(q){
      var hay=[b.guest,b.ref,b.notes,listingName(b.listingId)].join(' ').toLowerCase();
      if(hay.indexOf(q)<0) return false;
    }
    return true;
  });
  a.sort(function(x,y){return f.when==='past'?y.checkIn.localeCompare(x.checkIn):x.checkIn.localeCompare(y.checkIn)});
  return a;
}
function renderList(){
  var tb=$('#tbody');
  if(!ready()){tb.innerHTML='';$('#listFoot').textContent='';$('#listCount').textContent='';return}
  var a=filtered();
  if(!a.length){
    tb.innerHTML='<tr><td colspan="7" class="empty-line" style="cursor:default">'+(S.bookings.length?'No bookings match these filters.':'No bookings yet. Use New booking to add the first one.')+'</td></tr>';
  }else{
    tb.innerHTML=a.map(function(b){
      var p=PLAT[b.platform], ok=validB(b), n=ok?nightsOf(b):0;
      return '<tr data-open="'+esc(b.id)+'" class="'+(b.status==='cancelled'?'cx':'')+'">'+
        '<td><button class="linklike gname" data-open="'+esc(b.id)+'">'+esc(b.guest)+'</button><span class="sub">'+plural(b.guests,'guest')+'</span></td>'+
        '<td>'+esc(listingName(b.listingId))+'</td>'+
        '<td><span class="chip '+p.cls+'">'+p.name+'</span></td>'+
        '<td>'+(ok?esc(range(b.checkIn,b.checkOut)):'<span class="sub">Dates missing</span>')+'<span class="sub">'+(ok?plural(n,'night'):'')+'</span></td>'+
        '<td class="num">'+money(b.total)+'</td>'+
        '<td><div class="st"><span class="chip '+b.status+'">'+STATUS[b.status]+'</span>'+(D.clash[b.id]?'<span class="chip clash">Double booking</span>':'')+'</div></td>'+
        '<td class="mono">'+esc(b.ref||'–')+'</td></tr>';
    }).join('');
  }
  var sum=a.filter(function(b){return b.status!=='cancelled'}).reduce(function(s,b){return s+b.total},0);
  $('#listCount').textContent=plural(a.length,'booking');
  $('#listFoot').textContent=a.length?('Payout shown, cancelled stays excluded: '+money(sum)):'';
}

/* ---------- toast + helpers ---------- */
var toastT=0;
function toast(msg){
  var t=$('#toast'); t.textContent=msg; t.hidden=false;
  clearTimeout(toastT); toastT=setTimeout(function(){t.hidden=true},3400);
}
function arm(btn,label,run){
  if(btn.dataset.armed){clearTimeout(+btn.dataset.armed);delete btn.dataset.armed;run();return}
  var orig=btn.textContent; btn.textContent=label; btn.classList.add('armed');
  btn.dataset.armed=setTimeout(function(){btn.textContent=orig;btn.classList.remove('armed');delete btn.dataset.armed},4000);
}

/* ---------- drawer ---------- */
function openDrawer(title,html){
  S.drawer=true;
  $('#dtitle').textContent=title; $('#dbody').innerHTML=html;
  $('#drawer').hidden=false; $('#scrim').hidden=false;
  $('#dbody').scrollTop=0;
}
function closeDrawer(){
  S.drawer=null; $('#drawer').hidden=true; $('#scrim').hidden=true; $('#dbody').innerHTML='';
}
function blankBooking(def){
  var t=todayIso();
  var d=Object.assign({id:'',platform:'airbnb',guest:'',listingId:S.listings[0]?S.listings[0].id:'',checkIn:t,checkOut:toIso(toNum(t)+1),guests:2,total:'',status:'confirmed',ref:'',notes:''},def||{});
  return d;
}
function openBooking(id,def){
  if(!S.listings.length){toast('Add a listing first.');openListings();return}
  var b;
  if(id){
    b=S.bookings.filter(function(x){return x.id===id})[0];
    if(!b){toast('That booking is no longer here.');return}
  }else b=blankBooking(def);
  openDrawer(id?'Edit booking':'New booking',formHtml(b));
  $('#bform').dataset.id=id||'';
  refreshForm();
  var g=$('#f-guest'); if(g&&!id) g.focus();
}
function formHtml(b){
  var lopts=S.listings.map(function(l){return '<option value="'+esc(l.id)+'"'+(l.id===b.listingId?' selected':'')+'>'+esc(l.name)+'</option>'}).join('');
  if(b.listingId&&!S.listings.some(function(l){return l.id===b.listingId})) lopts='<option value="'+esc(b.listingId)+'" selected>Unknown listing</option>'+lopts;
  var plat=Object.keys(PLAT).map(function(k){
    return '<label class="'+PLAT[k].cls+(b.platform===k?' on':'')+'"><input type="radio" name="platform" value="'+k+'"'+(b.platform===k?' checked':'')+'>'+PLAT[k].name+'</label>';
  }).join('');
  var stat=Object.keys(STATUS).map(function(k){return '<option value="'+k+'"'+(b.status===k?' selected':'')+'>'+STATUS[k]+'</option>'}).join('');
  return '<form id="bform" novalidate>'+
    '<div class="field"><span class="fl" id="fl-ch">Channel</span><div class="seg" role="radiogroup" aria-labelledby="fl-ch">'+plat+'</div></div>'+
    '<div class="field"><label for="f-guest">Guest name</label><input id="f-guest" name="guest" type="text" autocomplete="off" value="'+esc(b.guest)+'"></div>'+
    '<div class="field"><label for="f-listing">Listing</label><select id="f-listing" name="listingId">'+lopts+'</select></div>'+
    '<div class="row2"><div class="field"><label for="f-in">Check-in</label><input id="f-in" name="checkIn" type="date" value="'+esc(b.checkIn)+'"></div>'+
    '<div class="field"><label for="f-out">Check-out</label><input id="f-out" name="checkOut" type="date" value="'+esc(b.checkOut)+'"></div></div>'+
    '<p class="sub" id="nightsOut" aria-live="polite" style="margin:-6px 0 0"></p>'+
    '<div id="formWarn" aria-live="polite"></div>'+
    '<div class="row2"><div class="field"><label for="f-guests">Guests</label><input id="f-guests" name="guests" type="number" min="1" step="1" inputmode="numeric" value="'+esc(b.guests)+'"></div>'+
    '<div class="field"><label for="f-total">Total payout ('+esc(S.currency)+')</label><input id="f-total" name="total" type="number" min="0" step="any" inputmode="decimal" value="'+esc(b.total||'')+'"></div></div>'+
    '<div class="row2"><div class="field"><label for="f-status">Status</label><select id="f-status" name="status">'+stat+'</select></div>'+
    '<div class="field"><label for="f-ref">Confirmation code</label><input id="f-ref" name="ref" type="text" autocomplete="off" placeholder="'+esc(PLAT[b.platform].hint)+'" value="'+esc(b.ref)+'"></div></div>'+
    '<div class="field"><label for="f-notes">Notes</label><textarea id="f-notes" name="notes">'+esc(b.notes)+'</textarea></div>'+
    '<p class="ferr" id="formErr" role="alert"></p>'+
    '<div class="dfoot"><button class="btn primary" type="submit">Save booking</button><button class="btn" type="button" data-act="close">Cancel</button>'+
    (b.id?'<span class="spacer"></span><button class="btn danger" type="button" data-act="del-booking">Delete</button>':'')+'</div>'+
  '</form>';
}
function formVals(){
  var f=$('#bform'); if(!f) return null;
  var r=f.querySelector('input[name=platform]:checked');
  return {
    platform:r?r.value:'airbnb', guest:f.guest.value.trim(), listingId:f.listingId.value,
    checkIn:f.checkIn.value, checkOut:f.checkOut.value, guests:Number(f.guests.value),
    total:f.total.value===''?0:Number(f.total.value), status:f.status.value, ref:f.ref.value.trim(), notes:f.notes.value.trim()
  };
}
function refreshForm(){
  var f=$('#bform'); if(!f) return;
  var v=formVals(), id=f.dataset.id;
  $$('.seg label',f).forEach(function(l){l.classList.toggle('on',l.querySelector('input').checked)});
  f.ref.placeholder=PLAT[v.platform].hint;
  var ok=isDate(v.checkIn)&&isDate(v.checkOut)&&v.checkOut>v.checkIn;
  if(isDate(v.checkIn)) f.checkOut.min=toIso(toNum(v.checkIn)+1);
  $('#nightsOut').textContent=ok?plural(toNum(v.checkOut)-toNum(v.checkIn),'night'):'';
  var w=$('#formWarn'); w.innerHTML='';
  if(ok&&v.status!=='cancelled'&&v.listingId){
    var hits=S.bookings.filter(function(x){return x.id!==id&&x.listingId===v.listingId&&x.status!=='cancelled'&&validB(x)&&x.checkIn<v.checkOut&&v.checkIn<x.checkOut});
    if(hits.length){
      w.innerHTML='<div class="warnbox"><b>This overlaps another stay.</b> '+hits.map(function(x){return esc(x.guest)+' ('+PLAT[x.platform].name+', '+esc(range(x.checkIn,x.checkOut))+')'}).join('; ')+'.</div>';
    }
  }
}
function saveBooking(){
  var f=$('#bform'), v=formVals(), err=$('#formErr'), id=f.dataset.id;
  function fail(msg,el){err.textContent=msg;if(el)el.focus()}
  if(!v.guest) return fail('Enter the guest name.',f.guest);
  if(!v.listingId||!S.listings.some(function(l){return l.id===v.listingId})) return fail('Choose a listing.',f.listingId);
  if(!isDate(v.checkIn)) return fail('Enter a check-in date.',f.checkIn);
  if(!isDate(v.checkOut)||v.checkOut<=v.checkIn) return fail('Check-out must be after check-in.',f.checkOut);
  if(!(v.guests>=1)) return fail('Guests must be at least 1.',f.guests);
  if(!(v.total>=0)||isNaN(v.total)) return fail('Payout must be a number, zero or more.',f.total);
  err.textContent='';
  var current=id?S.bookings.filter(function(x){return x.id===id})[0]:null;
  var obj=Object.assign({id:id||newId('b-'),example:false,currency:S.currency},v);
  if(current)obj.version=current.version;
  obj.guests=Math.round(v.guests);
  var btn=f.querySelector('button[type=submit]'); btn.disabled=true;
  put('bookings',obj).then(function(){
    closeDrawer(); toast(id?'Booking updated.':'Booking added.');
  }).catch(function(e){
    btn.disabled=false;
    if(e&&e.status===412){
      err.textContent='This booking changed elsewhere. Reload it before saving.';
      var reload=document.createElement('button');
      reload.className='btn sm'; reload.type='button'; reload.textContent='Reload booking';
      reload.addEventListener('click',function(){
        refreshFromApi().then(function(){openBooking(id)}).catch(function(error){err.textContent=errMsg(error)});
      });
      err.appendChild(document.createTextNode(' '));
      err.appendChild(reload);
    }else err.textContent=errMsg(e);
  });
}
function openListings(){
  openDrawer('Listings',listingsHtml());
}
function listingsHtml(){
  var rows=S.listings.map(function(l){
    var n=S.bookings.filter(function(b){return b.listingId===l.id}).length;
    return '<div class="lrow" data-lid="'+esc(l.id)+'">'+
      '<div class="field"><label for="ln-'+esc(l.id)+'">Name</label><input id="ln-'+esc(l.id)+'" class="l-name" type="text" value="'+esc(l.name)+'"></div>'+
      '<div class="field"><label for="la-'+esc(l.id)+'">Area or room type</label><input id="la-'+esc(l.id)+'" class="l-area" type="text" value="'+esc(l.area)+'"></div>'+
      '<div class="lrow-actions"><span class="sub">'+plural(n,'booking')+'</span><span class="spacer"></span>'+
      '<button class="btn sm" data-act="save-listing" data-id="'+esc(l.id)+'">Save</button>'+
      '<button class="btn sm danger" data-act="del-listing" data-id="'+esc(l.id)+'">Delete</button></div></div>';
  }).join('');
  var cur=Object.keys(CUR).map(function(c){return '<option value="'+c+'"'+(c===S.currency?' selected':'')+'>'+c+'</option>'}).join('');
  return '<h3>Your listings</h3>'+(rows||'<p class="sub">No listings yet.</p>')+
    '<h3>Add a listing</h3><div class="lrow" id="newListing">'+
    '<div class="field"><label for="nl-name">Name</label><input id="nl-name" type="text" placeholder="e.g. Hillside Studio"></div>'+
    '<div class="field"><label for="nl-area">Area or room type</label><input id="nl-area" type="text" placeholder="Optional"></div>'+
    '<p class="ferr" id="listErr" role="alert"></p>'+
    '<div class="lrow-actions"><button class="btn primary sm" data-act="add-listing">Add listing</button></div></div>'+
    '<h3>Currency</h3><div class="field"><label for="cur">Amounts are shown in</label><select id="cur">'+cur+'</select></div>';
}

/* ---------- actions ---------- */
function exportCsv(){
  var head=['Channel','Listing','Guest','Guests','Check-in','Check-out','Nights','Payout','Currency','Status','Confirmation code','Notes'];
  function cell(v,text){
    v=String(v==null?'':v);
    if(text&&/^[=+\-@\t\r]/.test(v)) v="'"+v;
    return /[",\n\r]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;
  }
  var rows=S.bookings.slice().sort(function(a,b){return a.checkIn.localeCompare(b.checkIn)}).map(function(b){
    return [cell(PLAT[b.platform].name),cell(listingName(b.listingId),1),cell(b.guest,1),b.guests,b.checkIn,b.checkOut,validB(b)?nightsOf(b):'',b.total,S.currency,STATUS[b.status],cell(b.ref,1),cell(b.notes,1)].join(',');
  });
  var csv=head.join(',')+'\n'+rows.join('\n');
  var blob=new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8'});
  var url=URL.createObjectURL(blob), link=document.createElement('a');
  link.href=url; link.download='stay-ledger-'+todayIso()+'.csv';
  document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
  toast('Export ready.');
}
function clearExamples(){
  var bs=S.bookings.filter(function(b){return b.example}), ls=S.listings.filter(function(l){return l.example});
  var p=Promise.resolve();
  bs.forEach(function(b){p=p.then(function(){return del('bookings',b.id)})});
  ls.forEach(function(l){p=p.then(function(){return del('listings',l.id)})});
  p.then(function(){toast('Examples removed.')}).catch(function(e){toast(errMsg(e))});
}
function act(name,el){
  switch(name){
    case 'new': openBooking(null); break;
    case 'listings': openListings(); break;
    case 'close': closeDrawer(); break;
    case 'logout':
      api.logout().then(function(){S.mode='loading';showLogin('')}).catch(function(e){toast(errMsg(e))});
      break;
    case 'prev': S.winStart=toIso(toNum(S.winStart)-7); renderTimeline(); break;
    case 'next': S.winStart=toIso(toNum(S.winStart)+7); renderTimeline(); break;
    case 'today': S.winStart=toIso(toNum(todayIso())-3); renderTimeline(); break;
    case 'export': exportCsv(); break;
    case 'clear-examples': arm(el,'Confirm removal',clearExamples); break;
    case 'del-booking':
      arm(el,'Confirm delete',function(){
        var id=$('#bform').dataset.id;
        del('bookings',id).then(function(){closeDrawer();toast('Booking deleted.')}).catch(function(e){$('#formErr').textContent=errMsg(e)});
      });
      break;
    case 'save-listing':
      var row=el.closest('.lrow'), id=el.dataset.id, cur=S.listings.filter(function(x){return x.id===id})[0];
      var nm=$('.l-name',row).value.trim();
      if(!nm){toast('A listing needs a name.');return}
      put('listings',Object.assign({},cur,{name:nm,area:$('.l-area',row).value.trim(),example:false})).then(function(){toast('Listing saved.')}).catch(function(e){toast(errMsg(e))});
      break;
    case 'del-listing':
      var lid=el.dataset.id, cnt=S.bookings.filter(function(b){return b.listingId===lid}).length;
      if(cnt){toast('Delete or move its '+plural(cnt,'booking')+' first.');return}
      arm(el,'Confirm delete',function(){
        del('listings',lid).then(function(){if(S.drawer)$('#dbody').innerHTML=listingsHtml();toast('Listing deleted.')}).catch(function(e){toast(errMsg(e))});
      });
      break;
    case 'add-listing':
      var n=$('#nl-name').value.trim();
      if(!n){$('#listErr').textContent='Enter a name for the listing.';$('#nl-name').focus();return}
      put('listings',{id:newId('l-'),name:n,area:$('#nl-area').value.trim(),example:false}).then(function(){
        $('#dbody').innerHTML=listingsHtml(); toast('Listing added.');
      }).catch(function(e){$('#listErr').textContent=errMsg(e)});
      break;
  }
}

/* ---------- events ---------- */
document.addEventListener('click',function(e){
  var o=e.target.closest('[data-open]');
  if(o){openBooking(o.dataset.open);return}
  var a=e.target.closest('[data-act]');
  if(a){act(a.dataset.act,a);return}
  var tr=e.target.closest('.track');
  if(tr&&!e.target.closest('.bar')){
    var i=Math.floor((e.clientX-tr.getBoundingClientRect().left)/DAYW);
    var iso=toIso(toNum(S.winStart)+i);
    openBooking(null,{listingId:tr.dataset.l,checkIn:iso,checkOut:toIso(toNum(iso)+1)});
  }
});
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&S.drawer)closeDrawer()});
document.addEventListener('submit',function(e){
  if(e.target.id==='bform'){e.preventDefault();saveBooking()}
});
document.addEventListener('input',function(e){
  if(e.target.closest('#bform')) refreshForm();
});
document.addEventListener('change',function(e){
  var t=e.target;
  if(t.closest('#bform')){
    if(t.id==='f-in'&&isDate(t.value)){
      var out=$('#f-out');
      if(!isDate(out.value)||out.value<=t.value) out.value=toIso(toNum(t.value)+1);
    }
    refreshForm();
  }
  if(t.id==='cur'){
    putCurrency(t.value).then(function(){toast('Currency updated.')}).catch(function(err){toast(errMsg(err))});
  }
});
$('#fq').addEventListener('input',function(e){S.filters.q=e.target.value;renderList()});
[['fplat','platform'],['flist','listing'],['fstat','status'],['fwhen','when']].forEach(function(p){
  $('#'+p[0]).addEventListener('change',function(e){S.filters[p[1]]=e.target.value;renderList()});
});

/* ---------- boot ---------- */
var refreshTimer=0;
var pollTimer=0;
function showLogin(message){
  if(pollTimer){clearInterval(pollTimer);pollTimer=0}
  $('.app').hidden=true;
  $('#loginView').hidden=false;
  $('#loginError').textContent=message||'';
  $('#loginEmail').focus();
}
function showApp(){
  $('#loginView').hidden=true;
  $('.app').hidden=false;
  $('#loginError').textContent='';
}
function refreshFromApi(){
  return Promise.all([api.listings(),api.bookings(),api.settings()]).then(function(result){
    S.listings=result[0].map(function(item){return normListing(item.id,item)});
    S.bookings=result[1].map(function(item){return normBooking(item.id,item)});
    if(CUR[result[2].currency]) S.currency=result[2].currency;
    S.loaded={l:true,b:true,s:true};
    S.slow=false;
    schedule();
  }).catch(function(error){
    S.slow=true;
    schedule();
    throw error;
  });
}
function refreshAfterMutation(){
  return refreshFromApi().catch(function(){
    S.slow=true;
    schedule();
  });
}
function startPolling(){
  if(pollTimer) clearInterval(pollTimer);
  pollTimer=setInterval(refreshAfterMutation,60000);
}
function onFocus(){
  if(!$('.app').hidden) refreshAfterMutation();
}
window.addEventListener('focus',onFocus);
window.addEventListener('stayledger:data-changed',function(){
  if(!$('.app').hidden) refreshAfterMutation();
});
window.addEventListener('stayledger:unauthorized',function(){
  showLogin('Your session expired. Sign in again to continue.');
});
$('#loginForm').addEventListener('submit',function(event){
  event.preventDefault();
  var form=event.currentTarget, button=form.querySelector('button[type=submit]');
  $('#loginError').textContent='';
  button.disabled=true;
  api.login($('#loginEmail').value.trim(),$('#loginPassword').value).then(function(){
    S.mode=isMockMode?'mock':'api';
    showApp();
    return refreshFromApi();
  }).then(function(){
    startPolling();
    toast('Signed in.');
  }).catch(function(error){
    $('#loginError').textContent=error&&error.status===401?'Email or password is incorrect.':errMsg(error);
  }).finally(function(){button.disabled=false});
});
function init(){
  $('.app').hidden=true;
  $('#btnExport').hidden=false;
  api.session().then(function(result){
    if(!result.user){
      showLogin('');
      return;
    }
    S.mode=isMockMode?'mock':'api';
    showApp();
    return refreshFromApi().then(startPolling);
  }).catch(function(error){
    showLogin('Could not connect to Stay Ledger. Check the server and try again. '+errMsg(error));
  });
}
init();
})();
