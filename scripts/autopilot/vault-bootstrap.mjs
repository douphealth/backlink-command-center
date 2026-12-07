// Dedicated owner-only recovery: no vault mutation, no plaintext artifact.
import {createPublicKey,publicEncrypt,createCipheriv,randomBytes,constants} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const label=n=>Buffer.from('linkforge-private-v1|'+n,'utf8');
export function ownerRequest(e){
  return e.GITHUB_REPOSITORY==='douphealth/backlink-command-center'
    &&e.GITHUB_REPOSITORY_ID==='1428103298'
    &&e.GITHUB_REF==='refs/heads/main'
    &&e.GITHUB_ACTOR_ID==='258463698'
    &&e.GITHUB_EVENT_NAME==='workflow_dispatch'
    &&e.GITHUB_WORKFLOW_REF==='douphealth/backlink-command-center/.github/workflows/vault-bootstrap.yml@refs/heads/main';
}
export function wrapKeys(publicKey,nonce,candidates){
  if(!/^[a-f0-9]{32}$/.test(nonce)||typeof publicKey!=='string'||publicKey.length>1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(publicKey))throw Error('Invalid request');
  const key=createPublicKey({key:Buffer.from(publicKey,'base64'),format:'der',type:'spki'});
  if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength!==3072||key.asymmetricKeyDetails?.publicExponent!==65537n)throw Error('Invalid public key');
  const keys=[...new Set(candidates.filter(k=>typeof k==='string'&&k.length>=16&&k.length<=1024))];
  if(!keys.length||keys.length>2)throw Error('No valid vault key');
  const aes=randomBytes(32),iv=randomBytes(12),plain=Buffer.from(JSON.stringify(keys),'utf8');
  try{
    const cipher=createCipheriv('aes-256-gcm',aes,iv);
    cipher.setAAD(label(nonce));
    const ct=Buffer.concat([cipher.update(plain),cipher.final(),cipher.getAuthTag()]);
    const wrapped=publicEncrypt({key,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256',oaepLabel:label(nonce)},aes);
    return {v:1,nonce,iv:iv.toString('base64'),wrapped:wrapped.toString('base64'),ct:ct.toString('base64')};
  }finally{aes.fill(0);plain.fill(0)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(!ownerRequest(process.env))throw Error('Forbidden');
    const envelope=wrapKeys(process.env.PRIVATE_PUBLIC_KEY,process.env.PRIVATE_NONCE,[process.env.LINKFORGE_DATA_KEY,process.env.LINKFORGE_DATA_KEY_NEXT]);
    const dir=join(process.env.RUNNER_TEMP,'linkforge-private');
    mkdirSync(dir,{recursive:true,mode:0o700});
    writeFileSync(join(dir,'envelope.json'),JSON.stringify(envelope),{mode:0o600,flag:'wx'});
    console.log('Encrypted private-access envelope prepared.');
  }catch{
    console.error('Private access could not be prepared. No secret was printed.');
    process.exitCode=1;
  }
}
