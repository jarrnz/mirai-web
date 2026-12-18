import {SPEECH,line,loadRows,history,remaining,spendingProblem,isPhoneMic,passed,report} from './core.js'
import {Session,microphones,testSpeaker,testEcho,events,log} from './audio.js'
import {checkRelay,call,converse} from './live.js'
import {seal,unseal} from './lock.js'

// Another website must not be able to show Mirai inside its own page and steal taps.
if(window.top!==window.self){document.body.replaceChildren();throw Error('Mirai does not run inside other pages')}

const el=id=>document.getElementById(id)
const store={
  get(key){try{return localStorage.getItem('mirai-web-'+key)}catch{return null}},
  set(key,value){try{value===null?localStorage.removeItem('mirai-web-'+key):localStorage.setItem('mirai-web-'+key,value)}catch{say('This browser would not save that.')}}
}
const defaults={model:'gpt-6.1-terra',voice:'marin',transport:'auto',length:'Brief',language:'Off',speak:false,save:false,shareContext:false,ceiling:0,mic:''}
let prefs={...defaults}
try{const saved=JSON.parse(store.get('prefs')??'{}');for(const k in defaults)if(typeof saved[k]===typeof defaults[k])prefs[k]=saved[k]}catch{}
let rows=prefs.save?loadRows(store.get('chat')):[]
let locked=store.get('relay'),relay=null,usage=null,live=false,session=null,busy=false,recognizer=null,results=[],pending=null

function mic(on){
  el('micState').hidden=!on||el('audio').open
  el('testMic').hidden=!on||!el('audio').open
}
function newSession(){
  const s=new Session()
  s.onmic=on=>{if(session===s)mic(on)}
  return s
}
function say(text){el('status').textContent=text}
function persist(){store.set('prefs',JSON.stringify(prefs));store.set('chat',prefs.save&&rows.length?JSON.stringify(rows):null)}
function add(role,content,cloud){if(!content)return;rows=[...rows,line(role,content,cloud)].slice(-100);persist();render()}
function render(){
  const box=el('messages'),shown=rows.length?rows:[line('assistant',live?'Live AI is ready. Tap Talk to start a voice conversation.':'Hi, I’m Mirai. This is free practice mode, not a real AI yet. Try “What time is it?”, or tap the device button at the top to test your glasses.')]
  box.replaceChildren(...shown.map(r=>{
    const a=document.createElement('article')
    a.className=r.role
    a.textContent=r.content
    if(live&&rows.length&&!r.cloud){const s=document.createElement('small');s.textContent='On this phone only';a.append(s)}
    return a
  }))
  box.scrollTop=box.scrollHeight
  const on=busy||!!session||!!recognizer
  el('talk').textContent=on?'Stop':'Talk'
  el('talk').className=on?'stop':'main'
  el('input').disabled=on
  el('openAudio').textContent=isPhoneMic(prefs.mic)?'iPhone':prefs.mic
  for(const id of ['openAudio','openSettings'])el(id).disabled=on
  el('mode').textContent=live?`Live AI · ${session?'Realtime':prefs.model==='gpt-6.3-astra'?'Astra':'Terra'} · ${remaining(usage,prefs.ceiling)}¢ left`:'Free practice mode'
  el('unpaired').hidden=!!locked
  el('paired').hidden=!locked
  el('live').textContent=live?'Turn off live AI':'Turn on live AI'
  el('usage').textContent=usage?`Set aside this month: ${usage.used}¢ of ${usage.limit}¢. Today: ${usage.dayUsed}¢ of ${usage.dayLimit}¢. ${usage.direct?'Direct voice available.':'Relay audio only.'} Left on this phone: ${remaining(usage,prefs.ceiling)}¢.`:'Paired and locked. Turning on live AI asks for your passcode.'
}
function stop(message=''){
  mic(false)
  el('fallback').hidden=true
  pending?.abort();pending=null
  const r=recognizer;recognizer=null
  if(r){clearTimeout(r.timer);try{r.abort()}catch{}}
  const s=session;session=null
  s?.stop()
  window.speechSynthesis?.cancel()
  busy=false
  if(message!==null)say(message)
  render()
}
const consent=(text,button='I have permission',secret=false)=>new Promise(resolve=>{
  el('consentText').textContent=text
  el('agree').textContent=button
  el('unlock').hidden=!secret
  el('unlock').value=''
  const box=el('consent')
  box.returnValue=''
  box.onclose=null
  // Resolve inside the tap itself. iOS allows sound and microphone only there.
  const yes=()=>{const code=el('unlock').value;el('unlock').value='';box.onclose=null;box.close('yes');resolve(secret?code:true)}
  el('agree').onclick=yes
  el('unlock').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();yes()}}
  box.onclose=()=>{el('unlock').value='';resolve(false)}
  box.showModal()
})

// Replies
function speak(text){
  const synth=window.speechSynthesis
  if(!synth)return
  const u=new SpeechSynthesisUtterance(text)
  u.lang=({Spanish:'es-ES',French:'fr-FR',Japanese:'ja-JP',German:'de-DE',Italian:'it-IT',Korean:'ko-KR',Chinese:'zh-CN',Portuguese:'pt-BR'})[prefs.language]??'en-US'
  synth.cancel()
  synth.speak(u)
}
const settings=()=>({model:prefs.model,voice:prefs.voice,length:prefs.length,language:prefs.language,ceiling:prefs.ceiling,history:history(rows,prefs.shareContext)})
async function send(text,spoken=false){
  text=text.trim()
  if(!text||busy||session)return
  if(!live){
    add('user',text,false)
    const reply=Mirai.answer(text,rows.slice(0,-1),prefs.language,prefs.length==='Detailed')
    add('assistant',reply,false)
    if(prefs.speak||spoken)speak(reply)
    return
  }
  const problem=spendingProblem(prefs.model,usage,prefs.ceiling)
  if(problem)return say(problem)
  const body={...settings(),text}
  add('user',text,true)
  busy=true
  const mine=pending=new AbortController()
  say('Thinking…');render()
  try{
    const r=await call(relay,'/ask',body,mine.signal)
    if(pending!==mine)return
    usage={...r.usage,direct:usage.direct};pending=null;busy=false
    say('')
    add('assistant',r.text,true)
    if(prefs.speak)speak(r.text)
  }catch(e){if(pending===mine){stop(e.message);refresh()}}
}
async function refresh(){
  const current=relay
  if(!current)return
  try{
    const state=await call(current,'/usage')
    if(current===relay){usage=state;render()}
  }catch{}
}

// Voice
async function talk(forceRelay=false){
  el('fallback').hidden=true
  if(busy||session||recognizer)return stop()
  if(live){
    const problem=spendingProblem(SPEECH,usage,prefs.ceiling)
    if(problem)return say(problem)
    const direct=!forceRelay&&!!usage.direct&&prefs.transport==='auto'&&!!globalThis.RTCPeerConnection
    const route=direct?'Audio streams directly to OpenAI. Your relay handles call controls and transcripts.':'Audio streams through your relay to OpenAI.'
    if(!await consent(route+' Up to 60 seconds, 8 replies and a 100¢ reservation. Start only if everyone within earshot agrees.'))return
    if(document.hidden||!live||!relay)return
    const s=session=newSession()
    s.onlost=why=>{if(session===s)stop(why)}
    say('Connecting…');render()
    try{
      const why=await converse(relay,s,{...settings(),direct},prefs.mic||'',{listening:()=>say('Listening through '+(s.input||'the microphone')),
        line:(role,text)=>add(role,text,true),interrupted:()=>add('assistant','Reply interrupted. Its text was not saved.',false)})
      if(session===s)stop(why)
    }catch(e){
      if(session===s){
        stop(e.name==='AbortError'?'':e.message)
        if(direct&&e.name!=='AbortError'&&!document.hidden)el('fallback').hidden=false
      }
    }
    return refresh()
  }
  const Speech=window.SpeechRecognition||window.webkitSpeechRecognition
  const typed='Voice typing isn’t available to this app. Tap the message box and use the microphone on the keyboard.'
  if(!Speech)return say(typed)
  if(!await consent('Safari turns your speech into text, and Apple may process the sound on its servers. Mirai does not store it. Start only if everyone within earshot agrees.'))return
  if(document.hidden)return
  const r=recognizer=new Speech()
  r.lang='en-US';r.continuous=false;r.interimResults=false
  const fail=why=>{if(recognizer===r){log('Speech recognition: '+why);stop(why==='no-speech'?'I didn’t hear anything. Try again.':typed)}}
  r.onresult=e=>{if(recognizer!==r)return;const words=e.results[0][0].transcript;stop(null);say('');send(words,true)}
  r.onerror=e=>fail(e.error)
  r.onend=()=>fail('ended without a result')
  // Some iOS versions never answer at all.
  r.timer=setTimeout(()=>fail('no response'),12000)
  try{r.start();mic(true);say('Listening…');render()}catch(e){fail(e.name)}
}

// Headset tests
async function showDevices(){
  let list=[]
  try{list=await microphones()}catch{}
  const names=[...new Set([...list.map(d=>d.label),...(prefs.mic?[prefs.mic]:[])])]
  const box=el('devices')
  box.replaceChildren(box.firstElementChild,...['',...names.filter(n=>!isPhoneMic(n))].map(name=>{
    const label=document.createElement('label'),input=document.createElement('input')
    const gone=name&&!list.some(d=>d.label===name)
    input.type='radio';input.name='mic';input.checked=name===(isPhoneMic(prefs.mic)?'':prefs.mic)
    input.onchange=()=>{prefs.mic=name;persist();render()}
    label.append(name?name+(gone?' · not found now':''):'iPhone, or whatever iOS picks',input)
    return label
  }))
}
async function find(){
  if(session)return
  if(!navigator.mediaDevices?.getUserMedia)return el('step').textContent='This browser offers no microphone access. Open Mirai from its https address in Safari.'
  if(!await consent('Safari shows device names only after microphone access. Mirai opens it for a moment and records nothing.','Continue'))return
  const s=session=newSession()
  for(const id of ['chime','echo','find'])el(id).disabled=true
  try{
    await s.openMicrophone('')
    el('inUse').textContent=s.input||'Not named by Safari'
    // One headset is an easy choice. With several, the person picks.
    const headsets=[...new Set([s.input,...(await microphones()).map(d=>d.label)])].filter(n=>!isPhoneMic(n))
    if(headsets.length===1){prefs.mic=headsets[0];persist();render();el('step').textContent=`Found ${headsets[0]}. Now play a chime.`}
    else if(headsets.length)el('step').textContent='Choose your glasses in the list.'
  }
  catch(e){el('step').textContent=explain(e)}
  finally{
    await showDevices()
    s.stop();if(session===s)session=null
    for(const id of ['chime','echo','find'])el(id).disabled=false
    render()
    el('inUse').textContent='Off'
    if(!el('devices').querySelectorAll('input')[1])el('step').textContent='Safari lists only the iPhone microphone. Check that the glasses are connected, then try again.'
  }
}
const explain=e=>e.name==='NotAllowedError'?'Microphone access is off. In iPhone Settings, open Apps › Safari › Microphone and choose Ask or Allow.':e.name==='AbortError'?'Stopped.':e.message
async function test(kind){
  if(session)return
  if(kind==='echo'&&!await consent('Mirai records four seconds in memory, plays it back once and discards it. Start only if everyone within earshot agrees.'))return
  const s=session=newSession()
  const running=on=>{for(const id of ['chime','echo','find'])el(id).disabled=on;el('stopTest').hidden=!on;el('level').hidden=!on||kind!=='echo'}
  s.onlost=why=>{el('step').textContent=why}
  running(true)
  el('step').textContent=kind==='echo'?'Opening the microphone…':'Playing…'
  try{
    const r=kind==='echo'
      ?await testEcho(s,prefs.mic,v=>{el('level').value=v},t=>{el('step').textContent=t;el('inUse').textContent=s.input||'Not named by Safari'})
      :await testSpeaker(s)
    results=[{...r,time:new Date().toISOString()},...results].slice(0,10)
    el('step').textContent=r.loudest<=-55?'Almost no sound reached the microphone. Check the glasses and try again.':''
  }catch(e){if(e.name!=='AbortError'||!el('step').textContent.includes('stopped'))el('step').textContent=explain(e)}
  s.stop();if(session===s)session=null
  running(false);el('level').value=0;el('inUse').textContent='Off'
  showResults();showDevices()
}
function showResults(){
  el('results').replaceChildren(...results.map(r=>{
    const box=document.createElement('div'),title=document.createElement('p')
    box.className='result'
    title.textContent=r.test==='echo'?`Microphone test · ${r.input||'unnamed microphone'}${passed(r)?' · Passed':''}`:'Speaker test'
    box.append(title)
    if(r.answer)box.append(r.answer==='yes'?'You heard it in the headset.':'You did not hear it in the headset.')
    else{
      const q=document.createElement('p'),row=document.createElement('div')
      q.textContent='Did you hear it in the headset?'
      row.className='row'
      for(const [a,t] of [['yes','Yes'],['no','No']]){const b=document.createElement('button');b.textContent=t;b.onclick=()=>{r.answer=a;showResults()};row.append(b)}
      box.append(q,row)
    }
    return box
  }))
  el('share').hidden=!results.length
}
async function share(){
  const standalone=navigator.standalone||matchMedia('(display-mode: standalone)').matches
  const text=report(results,events,`Mirai web 0.5.0 · ${standalone?'Home Screen app':'Safari tab'}\n${navigator.userAgent}`)
  try{if(navigator.share)await navigator.share({text});else{await navigator.clipboard.writeText(text);el('step').textContent='Report copied.'}}
  catch(e){if(e.name!=='AbortError')el('step').textContent='Could not share the report.'}
}

// Wiring
el('composer').onsubmit=e=>{e.preventDefault();const t=el('input').value;el('input').value='';send(t)}
el('input').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();el('composer').requestSubmit()}}
el('talk').onclick=()=>talk()
el('fallback').onclick=()=>talk(true)
el('openAudio').onclick=()=>{stop();showDevices();showResults();el('audio').showModal()}
el('openSettings').onclick=()=>{stop();render();el('settings').showModal();refresh()}
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>{stop();b.closest('dialog').close()}
el('find').onclick=find
el('chime').onclick=()=>test('chime')
el('echo').onclick=()=>test('echo')
el('stopTest').onclick=()=>{session?.stop();el('step').textContent='Stopped.'}
el('share').onclick=share
for(const id of ['model','voice','transport','length','language']){el(id).value=prefs[id];el(id).onchange=()=>{prefs[id]=el(id).value;persist();render()}}
for(const id of ['speak','save','shareContext']){el(id).checked=prefs[id];el(id).onchange=()=>{prefs[id]=el(id).checked;persist();if(id==='save'&&prefs.save)navigator.storage?.persist?.()}}
el('ceiling').value=prefs.ceiling
el('ceiling').onchange=()=>{prefs.ceiling=Math.min(10000,Math.max(0,Math.round(Number(el('ceiling').value)||0)));el('ceiling').value=prefs.ceiling;document.querySelectorAll('#settings [role=alert]').forEach(p=>p.remove());persist();render()}
el('erase').onclick=async()=>{if(await consent('Delete the whole conversation from this phone?','Delete')){stop('Conversation deleted.');rows=[];persist();render()}}
el('pair').onclick=async()=>{
  const b=el('pair');b.disabled=true
  try{
    const r=checkRelay(el('relay').value.trim(),el('token').value.trim())
    const pass=el('passcode').value
    el('settings').querySelectorAll('[role=alert]').forEach(p=>p.remove())
    const oneTime=/^m5_[A-Za-z0-9_-]{43}$/.test(r.token)
    if(oneTime){
      if(pass.length<12)throw Error('Use at least 12 characters for Cloudflare pairing.')
      if(!crypto.subtle)throw Error('A secure browser is required.')
      const paired=await call(r,'/pair',{})
      r.token=checkRelay(r.origin,paired.token).token
    }else await call(r,'/usage')
    const sealed=await seal(r,pass)
    store.set('relay',sealed)
    if(store.get('relay')!==sealed)throw Error('Storage unavailable. Enable storage and use a fresh code.')
    locked=sealed
    say('Relay paired.')
  }
  catch(e){alertIn(b,e.message==='Failed to fetch'||e.message==='Load failed'?'Could not reach the relay.':e.message)}
  el('token').value=el('passcode').value='';b.disabled=false;render()
}
function alertIn(after,text){let p=after.nextElementSibling;if(p?.role!=='alert'){p=document.createElement('p');p.role='alert';after.after(p)}p.textContent=text}
el('forget').onclick=()=>{stop();live=false;locked=relay=null;usage=null;store.set('relay',null);render()}
el('live').onclick=async()=>{
  if(live){live=false;relay=null;usage=null;return render()}
  if(!prefs.ceiling)return alertIn(el('forget'),'Set a phone limit above 0¢ first.')
  const code=await consent('Live AI is paid and billed to the OpenAI account behind your relay. ChatGPT Plus does not cover it. Continue only if the account holder approved it. Enter your Mirai passcode.','Unlock',true);
  if(!code)return
  const pairing=locked
  try{
    const r=await unseal(pairing,code),candidate=checkRelay(r.origin,r.token)
    const state=await call(candidate,'/usage')
    if(locked!==pairing||document.hidden||!el('settings').open)return
    if(state.live===false)throw Error('Paired. The operator has not enabled paid access.')
    relay=candidate;usage=state;live=true
  }
  catch(e){relay=null;alertIn(el('forget'),e.message==='Failed to fetch'||e.message==='Load failed'?'Could not reach the relay.':e.message)}
  render()
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){if(session||recognizer||busy)stop('Stopped because Mirai left the screen.')}
  else if(isPhoneMic(prefs.mic)===false)showDevices()
})
addEventListener('pagehide',()=>{
  stop(null);live=false;relay=usage=null
  el('passcode').value=el('token').value=el('unlock').value=''
  render()
})
const installed=navigator.standalone||matchMedia('(display-mode: standalone)').matches
el('install').hidden=!(/iPhone|iPad/.test(navigator.userAgent)&&!installed)
if('serviceWorker' in navigator&&isSecureContext)navigator.serviceWorker.register('sw.js').catch(()=>{})
render()
