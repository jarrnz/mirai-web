// Control and captions use the authenticated socket. Media uses WebRTC.
export async function directVoice(relay,session,settings,label,on,call){
  if(!globalThis.RTCPeerConnection)throw Error('WebRTC unavailable. Select Relay audio in Settings.')
  await session.openMicrophone(label)
  session.track.enabled=false
  const pc=new RTCPeerConnection(),speaker=new Audio()
  const abort=new AbortController()
  // A muted sink keeps Chromium decoding. The already unlocked session
  // context plays the remote track on the same route as the headset test.
  speaker.muted=true
  speaker.autoplay=true
  const output=session.context.createGain()
  output.connect(session.context.destination)
  speaker.setAttribute('playsinline','')
  const stop=session.stop.bind(session)
  return new Promise((resolve,reject)=>{
    let ws,done=false,ready=false,answered=false,muted=false
    let controlTimer
    let timer=setTimeout(()=>finish('Direct voice setup timed out.',true),26000)
    function finish(reason='',error=false){
      if(done)return
      done=true
      clearTimeout(timer)
      clearTimeout(controlTimer)
      abort.abort()
      pc.ontrack=pc.onconnectionstatechange=null
      if(ws){
        ws.onopen=ws.onclose=ws.onmessage=null
        try{ws.close()}catch{}
      }
      speaker.pause()
      speaker.srcObject=null
      pc.close()
      stop()
      if(error)reject(Error(reason))
      else resolve(reason)
    }
    session.stop=()=>finish()
    function connected(){
      if(done||ready||!answered||pc.connectionState!=='connected')return
      ready=true
      session.track.enabled=!muted
      on.listening()
    }
    pc.onconnectionstatechange=()=>{
      if(['failed','closed','disconnected'].includes(pc.connectionState))finish('Direct audio disconnected.',true)
      else connected()
    }
    pc.ontrack=e=>{
      speaker.srcObject=e.streams[0]??new MediaStream([e.track])
      session.context.createMediaStreamSource(speaker.srcObject).connect(output)
      session.context.resume().catch(()=>finish('Audio interrupted.',true))
      speaker.play().catch(()=>finish('Audio playback blocked. Try Relay audio in Settings.',true))
    }
    async function start(){
      pc.addTrack(session.track,session.stream)
      const events=pc.createDataChannel('oai-events')
      events.onmessage=({data})=>{
        if(done)return
        try{
          const e=JSON.parse(data)
          // Mute residual packets immediately while the provider clears the
          // interrupted buffer. The next answer starts a fresh playout.
          if(e.type==='input_audio_buffer.speech_started'&&!muted)output.gain.value=0
          if(e.type==='output_audio_buffer.started')output.gain.value=1
        }catch{finish('Invalid Realtime event.',true)}
      }
      const offer=await pc.createOffer()
      if(done)return
      await pc.setLocalDescription(offer)
      if(done)return
      const {ticket,heartbeat}=await call(relay,'/ticket',{},abort.signal)
      if(done)return
      ws=new WebSocket(relay.origin.replace('http','ws')+'/direct',['mirai.v1','ticket.'+ticket])
      const watch=()=>{
        clearTimeout(controlTimer)
        controlTimer=setTimeout(()=>finish('Voice control lost. Audio stopped.',true),14000)
      }
      ws.onopen=()=>{
        if(heartbeat)watch()
        ws.send(JSON.stringify({...settings,consent:true,sdp:offer.sdp}))
      }
      ws.onclose=e=>finish(e.reason||'Voice control disconnected.',!ready)
      ws.onmessage=async({data})=>{
        try{
          if(data==='ping'){
            ws.send('pong')
            watch()
            return
          }
          const x=JSON.parse(data)
          if(x.type==='answer'&&!answered){
            clearTimeout(timer)
            timer=setTimeout(()=>finish('The one-minute voice session ended.'),60000)
            await pc.setRemoteDescription({type:'answer',sdp:x.sdp})
            answered=true
            connected()
          }else if(x.type==='interrupt')on.interrupted()
          else if(x.type==='last_turn'){muted=true;session.mute()}
          else if(x.type==='user')on.line('user',x.text)
          else if(x.type==='assistant'){
            if(ready&&speaker.srcObject&&session.context.state==='running'&&output.gain.value>0)on.line('assistant',x.text)
            if(x.last){
              clearTimeout(timer)
              timer=setTimeout(()=>finish('This voice session reached its eight replies.'),450)
            }
          }
        }catch{finish('Invalid direct voice response.',true)}
      }
    }
    start().catch(()=>finish('Direct voice setup failed. Check pairing and connectivity.',true))
  })
}
