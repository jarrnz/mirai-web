(function(root){
  const phrases={
    hello:['Hola','Bonjour','こんにちは','Hallo'],
    'thank you':['Gracias','Merci','ありがとう','Danke'],
    'where is the station':['¿Dónde está la estación?','Où est la gare ?','駅はどこですか？','Wo ist der Bahnhof?'],
    'good morning':['Buenos días','Bonjour','おはようございます','Guten Morgen']
  }
  function answer(input,history,language='Off',long=false){
    const value=input.trim().toLowerCase().replace(/[?!.]+$/,'')
    if(language!=='Off'){
      const i=['Spanish','French','Japanese','German'].indexOf(language)
      return phrases[value]?.[i]||'The offline phrasebook knows “hello”, “thank you”, “good morning” and “where is the station?”.'
    }
    if(value.includes('what')&&value.includes('my name')){
      const saved=history.slice().reverse().filter(t=>t.role==='user').map(t=>t.content.match(/^my name is (.{1,40})/i)).find(Boolean)
      return saved?'You told me your name is '+saved[1]+'.':'I haven’t learned your name in this conversation.'
    }
    if(value.startsWith('my name is '))return 'Nice to meet you, '+input.slice(11).trim()+'.'
    if(value.includes('time'))return new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
    if(value.includes('camera')||value.includes('see'))return 'Choose Scan sample to inspect the simulated station sign.'
    if(value==='hello')return 'Hello. I’m Mirai. What would you like to try?'
    return long?'I’m offline. Try telling me “My name is Alex”, then ask what your name is. You can also translate a sample phrase or scan a simulated scene.':'Try “What time is it?” or “My name is Alex”.'
  }
  root.Mirai={answer}
})(globalThis)
