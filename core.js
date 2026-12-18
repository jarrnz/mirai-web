// Rules shared by the web app and its tests. No browser APIs. Mirrors Models.swift and Playback.swift.
export const FAST='gpt-6.1-terra', ADVANCED='gpt-6.3-astra', SPEECH='gpt-realtime-2.1'
export const RATE=24000
const allowances={[FAST]:2,[ADVANCED]:25,[SPEECH]:100}

// Follows each spoken answer until it has been played. Text is kept only if all of it was heard.
export class Playback {
  #pending=new Map(); #closed=new Set(); current=''
  begin(id){
    this.current=id
    if(id&&!this.#closed.has(id)&&!this.#pending.has(id))this.#pending.set(id,{queued:0,played:0,done:false})
  }
  get accepting(){return this.#pending.has(this.current)}
  queue(samples){const a=this.#pending.get(this.current);if(a)a.queued+=samples}
  played(id,samples){const a=this.#pending.get(id);if(a)a.played+=samples;return this.#finish(id)}
  audioDone(id){const a=this.#pending.get(id);if(a)a.done=true;return this.#finish(id)}
  transcript(id,text){
    if(this.#closed.has(id))return
    const a=this.#pending.get(id)??{queued:0,played:0,done:false}
    a.text=text
    this.#pending.set(id,a)
    return this.#finish(id)
  }
  #full(a){return a.done&&a.queued>0&&a.played>=a.queued}
  #finish(id){
    const a=this.#pending.get(id)
    if(!a||!this.#full(a)||a.text===undefined)return
    this.#pending.delete(id);this.#closed.add(id)
    return a.text
  }
  interrupt(){
    const a=this.#pending.get(this.current)
    if(!a||this.#full(a))return
    this.#pending.delete(this.current);this.#closed.add(this.current)
    return {id:this.current,ms:Math.floor(Math.min(a.played,a.queued)/(RATE/1000))}
  }
  end(){
    const cut=[...this.#pending.values()].some(a=>a.queued>0&&!this.#full(a))
    this.#pending.clear();this.#closed.clear();this.current=''
    return cut
  }
}

// Every message records whether it may ever leave the phone. Unknown means no.
export const line=(role,content,cloud=false)=>({role,content,cloud:cloud===true})
export function loadRows(text){
  try{
    const rows=JSON.parse(text)
    return Array.isArray(rows)?rows.filter(r=>['user','assistant'].includes(r?.role)&&typeof r.content==='string').slice(-100).map(r=>line(r.role,r.content,r.cloud)):[]
  }catch{return []}
}
export function history(rows,share){
  if(!share)return []
  const picked=[]
  for(const r of rows.filter(r=>r.cloud===true).slice(-8).reverse()){
    const next=[{role:r.role,content:r.content},...picked]
    if(new TextEncoder().encode(JSON.stringify(next)).length>5800)break
    picked.unshift(next[0])
  }
  return picked
}
export function remaining(usage,phoneLimit){
  if(!usage)return Math.max(0,phoneLimit)
  let left=Math.min(phoneLimit,usage.limit)-usage.used
  if(Number.isFinite(usage.dayLimit)&&Number.isFinite(usage.dayUsed))left=Math.min(left,usage.dayLimit-usage.dayUsed)
  return Math.max(0,left)
}
export function spendingProblem(model,usage,phoneLimit){
  const need=usage?.allowances?.[model]??allowances[model]??100,left=remaining(usage,phoneLimit)
  return left<need?`This needs a ${need}¢ allowance and ${left}¢ is left. Nothing was sent.`:''
}

// Converts microphone audio of any rate to 24 kHz, keeping position between blocks.
export class Resampler {
  constructor(from,to=RATE){this.step=from/to;this.at=0;this.last=0;this.started=false}
  push(input){
    if(this.step===1)return Float32Array.from(input)
    const out=[],n=input.length
    const get=i=>i<0?this.last:input[i]
    if(!this.started&&n){this.last=input[0];this.started=true}
    if(this.step>1){
      // Average the samples that each output covers. This also softens aliasing.
      while(this.at+this.step<=n){
        const a=this.at,b=a+this.step
        let sum=0
        for(let i=Math.floor(a);i<b;i++)sum+=get(i)*(Math.min(i+1,b)-Math.max(i,a))
        out.push(sum/this.step)
        this.at=b
      }
    }else while(this.at<=n-1){
      const i=Math.floor(this.at),f=this.at-i
      out.push(get(i)*(1-f)+(f?get(i+1)*f:0))
      this.at+=this.step
    }
    this.at-=n
    if(n)this.last=input[n-1]
    return Float32Array.from(out)
  }
}
export function encodePCM(samples){
  const view=new DataView(new ArrayBuffer(samples.length*2))
  samples.forEach((v,i)=>view.setInt16(i*2,Math.max(-1,Math.min(1,v))*32767,true))
  return view.buffer
}
export function decodePCM(buffer){
  const view=new DataView(buffer),out=new Float32Array(buffer.byteLength>>1)
  for(let i=0;i<out.length;i++)out[i]=view.getInt16(i*2,true)/32768
  return out
}
export function decibels(samples){
  if(!samples.length)return -100
  let sum=0
  for(const v of samples)sum+=v*v
  return Math.max(-100,20*Math.log10(Math.sqrt(sum/samples.length)+1e-9))
}
export function chime(rate){
  return Float32Array.from([660,880].flatMap(pitch=>{
    const n=Math.round(rate*.45),fade=rate*.03
    return Array.from({length:n},(_,i)=>Math.sin(2*Math.PI*pitch*i/rate)*.22*Math.min(1,Math.min(i,n-1-i)/fade))
  }))
}
export const isPhoneMic=label=>/^(iphone|ipad|built-in|default)\b/i.test(label)||!label
// The wearer's answer, the route that Safari reported and a real signal are all needed.
export const passed=r=>r.answer==='yes'&&r.test==='echo'&&!isPhoneMic(r.input)&&r.loudest>-55
export function report(results,events,info){
  const out=['Mirai web headset test',info,'']
  if(!results.length)out.push('No tests run.')
  for(const r of results)out.push(`${r.test==='echo'?'Microphone and speaker test':'Speaker test'} · ${r.test==='echo'?(passed(r)?'PASSED':'NOT PASSED'):'listening only'}`,
    `  Time: ${r.time}`,`  Input: ${r.test==='echo'?r.input||'not reported':'off'}`,'  Output: Safari does not report its name',
    ...(r.test==='echo'?[`  Sample rate: ${r.rate} Hz`,`  Loudest input: ${Math.round(r.loudest)} dB`]:[]),`  Heard in headset: ${r.answer??'not answered'}`)
  if(events.length)out.push('','Events',...events.map(e=>'  '+e))
  return out.join('\n')
}
