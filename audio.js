// Ordinary Bluetooth headset audio through Safari. No network.
import {chime,decibels,isPhoneMic} from './core.js'

const session=navigator.audioSession
const setSession=type=>{try{if(session)session.type=type}catch{}}
export const events=[]
export function log(text){events.push(new Date().toLocaleTimeString()+'  '+text);if(events.length>40)events.shift()}

export async function microphones(){
  const list=await navigator.mediaDevices.enumerateDevices()
  return list.filter(d=>d.kind==='audioinput'&&d.label).map(d=>({id:d.deviceId,label:d.label}))
}

/// One microphone and speaker session. A fresh AudioContext is used each time because
/// iOS web apps can lose sound after returning from the background.
export class Session {
  #stopped=false; #wake; #sources=new Set(); #next=0; #cleanup=[]
  onlost=()=>{}
  onmic=()=>{}
  get stopped(){return this.#stopped}

  // Must be called directly from a tap, before anything is awaited.
  constructor(){
    this.context=new (window.AudioContext||window.webkitAudioContext)()
    this.context.resume()
    // Without this, a 30-second auto-lock ends the conversation.
    this.#wake=navigator.wakeLock?.request('screen').then(w=>{if(this.#stopped)w.release();return w}).catch(()=>{})
  }
  async openMicrophone(label){
    const bluetooth=label&&!isPhoneMic(label)
    // Safari can hand over the iPhone microphone first. The second order is the known way to reroute it.
    for(const order of ['before','after']){
      setSession(order==='before'?'play-and-record':'auto')
      const wanted=label&&(await microphones()).find(d=>d.label===label)
      if(this.#stopped)throw new DOMException('Stopped','AbortError')
      this.stream=await navigator.mediaDevices.getUserMedia({audio:{
        ...(wanted?{deviceId:{exact:wanted.id}}:{}),channelCount:1,
        // iOS 27 makes sound crackle while echo cancellation is on. Headsets do their own.
        echoCancellation:!bluetooth,noiseSuppression:!bluetooth,autoGainControl:!bluetooth}})
      setSession('play-and-record')
      if(this.#stopped){this.#release();throw new DOMException('Stopped','AbortError')}
      this.track=this.stream.getAudioTracks()[0]
      this.onmic(true)
      if(!label||this.track.label===label)break
      log('Safari offered '+(this.track.label||'an unnamed microphone'))
      if(order==='after'){
        const got=this.track.label||'another microphone'
        this.stop()
        throw Error(`Safari used ${got}, not ${label}. Open Control Center, check the audio device, then try again.`)
      }
      this.#release()
    }
    this.input=this.track.label
    log('Microphone on: '+(this.input||'not named by Safari'))
    const lost=why=>{if(!this.#stopped){log(why);this.stop();this.onlost(why)}}
    this.track.addEventListener('ended',()=>lost('The microphone disconnected. Audio stopped.'))
    const changed=async()=>{
      if(!label||this.#stopped)return
      const list=await microphones().catch(()=>[])
      if(this.track.label!==label||!list.some(d=>d.label===label))lost(label+' disconnected. Audio stopped.')
    }
    const state=()=>{if(session?.state==='interrupted')lost('Paused by a call or another app. The microphone is off.')}
    navigator.mediaDevices.addEventListener('devicechange',changed)
    session?.addEventListener?.('statechange',state)
    this.#cleanup.push(()=>navigator.mediaDevices.removeEventListener('devicechange',changed),()=>session?.removeEventListener?.('statechange',state))
  }
  async listen(onblock){
    await this.context.audioWorklet.addModule('worklet.js')
    if(this.#stopped)return
    const source=this.context.createMediaStreamSource(this.stream)
    this.tap=new AudioWorkletNode(this.context,'microphone')
    this.tap.port.onmessage=e=>{if(!this.#stopped)onblock(e.data)}
    const silent=this.context.createGain()
    silent.gain.value=0
    source.connect(this.tap).connect(silent).connect(this.context.destination)
  }
  mute(){if(this.tap)this.tap.port.onmessage=null;this.track?.stop();this.onmic(false)}
  play(samples,rate,done=()=>{}){
    if(this.#stopped||!samples.length)return
    const buffer=this.context.createBuffer(1,samples.length,rate)
    buffer.copyToChannel(samples,0)
    const source=this.context.createBufferSource()
    source.buffer=buffer
    source.connect(this.context.destination)
    this.#next=Math.max(this.#next,this.context.currentTime+.04)
    source.start(this.#next)
    this.#next+=buffer.duration
    this.#sources.add(source)
    source.onended=()=>{if(this.#sources.delete(source))done()}
  }
  // Clearing the set first keeps stopped sound from being counted as heard.
  silence(){
    const playing=[...this.#sources]
    this.#sources.clear()
    this.#next=0
    for(const s of playing)try{s.stop()}catch{}
  }
  #release(){for(const t of this.stream?.getTracks()??[])t.stop();this.onmic(false)}
  stop(){
    if(this.#stopped)return
    this.#stopped=true
    this.#cleanup.forEach(f=>f())
    this.silence()
    this.#release()
    this.context.close().catch(()=>{})
    this.#wake?.then(w=>w?.release()).catch(()=>{})
    setSession('auto')
  }
}

const wait=ms=>new Promise(r=>setTimeout(r,ms))
const playAll=(s,samples,rate)=>Promise.race([new Promise(r=>s.play(samples,rate,r)),wait(samples.length/rate*1000+3000)])

export async function testSpeaker(s){
  setSession('playback')
  await playAll(s,chime(s.context.sampleRate),s.context.sampleRate)
  if(s.stopped)throw new DOMException('Stopped','AbortError')
  return {test:'listen'}
}
export async function testEcho(s,label,onlevel,onstep){
  await s.openMicrophone(label)
  const blocks=[],rate=s.context.sampleRate
  let loudest=-100,size=0
  onstep('Speak now')
  await s.listen(b=>{
    if(size>=rate*4)return
    blocks.push(b);size+=b.length
    const level=decibels(b)
    loudest=Math.max(loudest,level)
    onlevel(Math.min(1,Math.max(0,(level+60)/50)))
  })
  for(let i=0;i<80&&size<rate*4&&!s.stopped;i++)await wait(100)
  if(s.stopped)throw new DOMException('Stopped','AbortError')
  if(!size)throw Error('Safari delivered no microphone audio. Close the app fully and try again.')
  const all=new Float32Array(size)
  let at=0
  for(const b of blocks){all.set(b,at);at+=b.length}
  onlevel(0);onstep('Playing it back')
  await playAll(s,all,rate)
  if(s.stopped)throw new DOMException('Stopped','AbortError')
  return {test:'echo',input:s.input,rate,loudest}
}
