// The paid path. Nothing here runs until a relay is paired and live mode is turned on.
import {directVoice} from './direct.js'
import {Playback,Resampler,encodePCM,decodePCM,RATE} from './core.js'

const messages={401:'Check your relay token.',402:'Mirai’s spending limit for today or this month does not cover this request.',409:'Another request is in progress.',429:'Provider limit reached. Try later.'}
export function checkRelay(address,token){
  let url
  try{url=new URL(address)}catch{throw Error('Enter the full https address of your relay.')}
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('Enter only the https address of your relay.')
  if(token.startsWith('sk-')||!/^[A-Za-z0-9_-]{40,128}$/.test(token))throw Error('Enter the relay’s pairing token. Never enter an OpenAI key.')
  return {origin:url.origin,token}
}
export async function call(relay,path,body,signal){
  // Timeout ticket requests so capture cannot remain active on a stalled network.
  const timeout=path==='/ask'?80000:12000
  const controller=new AbortController()
  const cancel=()=>controller.abort()
  const initial=signal
  if(initial?.aborted)cancel()
  initial?.addEventListener('abort',cancel,{once:true})
  signal=controller.signal
  const timer=setTimeout(cancel,timeout)
  try{
    const r=await fetch(relay.origin+path,{method:body?'POST':'GET',signal,credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',redirect:'error',
      headers:{Authorization:'Bearer '+relay.token,...(body?{'Content-Type':'application/json'}:{})},body:body&&JSON.stringify(body)})
    if(path==='/pair'&&!r.ok)throw Error(r.status===401?'Pairing code is invalid, expired or already used.':'Pairing unavailable. Check relay initialization.')
    if(!r.ok)throw Error(messages[r.status]??'Request declined. Check the relay and model access.')
    return await r.json()
  }catch(e){
    if(signal.aborted&&!initial?.aborted)throw Error('Relay timeout. Check your connection.')
    throw e
  }finally{clearTimeout(timer);initial?.removeEventListener('abort',cancel)}
}
// Runs one voice conversation until it ends. Resolves with the reason.
export async function converse(relay,session,settings,label,on){
  if(settings.direct)return directVoice(relay,session,settings,label,on,call)
  await session.openMicrophone(label)
  // A browser cannot send the token with a WebSocket, so it trades it for a ticket that works once.
  const {ticket,heartbeat}=await call(relay,'/ticket',{})
  if(session.stopped)throw new DOMException('Stopped','AbortError')
  const socket=new WebSocket(relay.origin.replace('http','ws')+'/voice',['mirai.v1','ticket.'+ticket])
  socket.binaryType='arraybuffer'
  const playback=new Playback()
  let last=false,lastAnswer=false,ready=false
  return new Promise((resolve,reject)=>{
    let timer,controlTimer,done=false
    const watch=()=>{
      clearTimeout(controlTimer)
      controlTimer=setTimeout(()=>finish('Relay connection lost. Audio stopped.',true),14000)
    }
    const stopped=session.stop.bind(session)
    const finish=(reason,error)=>{
      if(done)return
      done=true
      clearTimeout(timer)
      clearTimeout(controlTimer)
      socket.onclose=socket.onmessage=socket.onerror=null
      if(playback.end())on.interrupted()
      try{socket.close()}catch{}
      stopped()
      error?reject(Error(reason)):resolve(reason)
    }
    session.stop=()=>finish('')
    const tell=x=>{if(socket.readyState===1)socket.send(JSON.stringify(x))}
    const heard=text=>{
      if(text===undefined)return
      on.line('assistant',text)
      if(lastAnswer&&!playback.accepting){tell({type:'finished'});finish('This voice session reached its eight replies.')}
    }
    timer=setTimeout(()=>finish('The relay did not answer.',true),15000)
    socket.onopen=()=>{
      if(heartbeat)watch()
      tell({...settings,consent:true})
    }
    socket.onerror=()=>{}
    socket.onclose=e=>finish(e.reason||'The connection to the relay closed.',!ready)
    socket.onmessage=async({data})=>{
      if(data==='ping'){socket.send('pong');watch();return}
      if(data instanceof ArrayBuffer){
        if(!playback.accepting)return
        const samples=decodePCM(data),id=playback.current
        playback.queue(samples.length)
        session.play(samples,RATE,()=>heard(playback.played(id,samples.length)))
        return
      }
      let x
      try{x=JSON.parse(data)}catch{return finish('The relay sent something unexpected.',true)}
      if(x.type==='ready'&&!ready){
        ready=true
        clearTimeout(timer)
        timer=setTimeout(()=>finish('The one-minute voice session ended.'),62000)
        const convert=new Resampler(session.context.sampleRate)
        try{await session.listen(block=>{
          // Drop audio rather than build up a delay on a slow connection.
          if(socket.readyState===1&&!last&&socket.bufferedAmount<48000){const pcm=encodePCM(convert.push(block));if(pcm.byteLength)socket.send(pcm)}
        })}catch{return finish('Safari could not start the microphone. Close Mirai fully and try again.',true)}
        if(!done)on.listening()
      }
      else if(x.type==='item'){playback.begin(x.id);if(last)lastAnswer=true}
      else if(x.type==='interrupt'){
        const cut=playback.interrupt()
        if(cut){session.silence();on.interrupted();tell({type:'truncate',...cut})}
      }
      else if(x.type==='assistant')heard(playback.transcript(x.id,x.text))
      else if(x.type==='audio_done')heard(playback.audioDone(x.id))
      else if(x.type==='user')on.line('user',x.text)
      else if(x.type==='last_turn'){last=true;session.mute()}
    }
  })
}
