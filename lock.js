// Keeps the relay token encrypted on this phone. The passcode is never stored or sent.
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b)))
const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0))
const rounds=600000
async function key(passcode,salt){
  const base=await crypto.subtle.importKey('raw',new TextEncoder().encode(passcode),'PBKDF2',false,['deriveKey'])
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:rounds},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
}
export async function seal(relay,passcode){
  if(passcode.length<8)throw Error('Choose a passcode of at least 8 characters.')
  const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12))
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},await key(passcode,salt),new TextEncoder().encode(JSON.stringify(relay)))
  return JSON.stringify({v:1,salt:b64(salt),iv:b64(iv),data:b64(data)})
}
export async function unseal(text,passcode){
  try{
    const x=JSON.parse(text)
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(x.iv)},await key(passcode,bytes(x.salt)),bytes(x.data))))
  }catch{throw Error('Wrong passcode.')}
}
