// Hands microphone blocks to the page. Runs on the audio thread.
registerProcessor('microphone',class extends AudioWorkletProcessor{
  constructor(){super();this.block=new Float32Array(2048);this.size=0}
  process([input]){
    const data=input[0]
    if(data)for(const v of data){
      this.block[this.size++]=v
      if(this.size===this.block.length){this.port.postMessage(this.block.slice());this.size=0}
    }
    return true
  }
})
