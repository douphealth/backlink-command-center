// Owner-only vault key recovery for the dashboard (.github/workflows/vault-bootstrap.yml; the browser side is
// public/vault-recovery.js). No vault mutation, no file, no plaintext anywhere: the only output is one job annotation
// holding an envelope that only the requesting browser can open.
//
// Envelope: the vault key(s) as JSON, AES-256-GCM under a fresh random key; that key wrapped with RSA-OAEP (SHA-256) to the
// browser's one-time RSA-3072 public key. The OAEP label and the GCM additional data both bind repository, run id and nonce,
// and the plaintext repeats them with the issue time, so an envelope cannot be moved to another request, run or repository,
// and the browser rejects a stale one. Fails closed: anything unexpected prints one generic line and exits non-zero.
import {createPublicKey,publicEncrypt,createCipheriv,randomBytes,constants} from 'node:crypto';
import {pathToFileURL} from 'node:url';

export const REPO='douphealth/backlink-command-center',REPO_ID='1428103298',OWNER='douphealth',OWNER_ID='258463698';
export const WORKFLOW_REF=`${REPO}/.github/workflows/vault-bootstrap.yml@refs/heads/main`;
export const TITLE='linkforge-private-v1';
export const label=(repo,runId,nonce)=>Buffer.from(`${TITLE}|${repo}|${runId}|${nonce}`,'utf8');
const b64url=b=>Buffer.from(b).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');

/** Only a workflow_dispatch of this workflow, on main, in this repository, started and triggered by the owner. */
export function ownerRequest(e){
  return e.GITHUB_REPOSITORY===REPO&&e.GITHUB_REPOSITORY_ID===REPO_ID&&e.GITHUB_REPOSITORY_OWNER_ID===OWNER_ID
    &&e.GITHUB_REF==='refs/heads/main'&&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_WORKFLOW_REF===WORKFLOW_REF
    &&e.GITHUB_ACTOR_ID===OWNER_ID&&e.GITHUB_ACTOR===OWNER&&e.GITHUB_TRIGGERING_ACTOR===OWNER&&/^[1-9][0-9]{0,19}$/.test(e.GITHUB_RUN_ID||'');
}

/** The envelope (base64url JSON, one line) for `candidates` (the vault key, and the next key during a rotation). */
export function wrapKeys(publicKey,nonce,candidates,{repo=REPO,runId,now=new Date()}={}){
  if(!/^[a-f0-9]{32}$/.test(String(nonce))||typeof publicKey!=='string'||publicKey.length>1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(publicKey))throw Error('Invalid request');
  if(!/^[1-9][0-9]{0,19}$/.test(String(runId)))throw Error('Invalid run');
  const key=createPublicKey({key:Buffer.from(publicKey,'base64'),format:'der',type:'spki'});
  if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength!==3072||key.asymmetricKeyDetails?.publicExponent!==65537n)throw Error('Invalid public key');
  const keys=[...new Set(candidates.filter(k=>typeof k==='string'&&k.length>=16&&k.length<=1024))];
  if(!keys.length||keys.length>2)throw Error('No valid vault key');
  const run=String(runId),aad=label(repo,run,nonce);
  const aes=randomBytes(32),iv=randomBytes(12),plain=Buffer.from(JSON.stringify({v:1,repo,run_id:run,nonce,issued_at:now.toISOString(),keys}),'utf8');
  try{
    const cipher=createCipheriv('aes-256-gcm',aes,iv);
    cipher.setAAD(aad);
    const ct=Buffer.concat([cipher.update(plain),cipher.final(),cipher.getAuthTag()]);
    const wrapped=publicEncrypt({key,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256',oaepLabel:aad},aes);
    return b64url(JSON.stringify({v:1,repo,run_id:run,nonce,iv:iv.toString('base64'),wrapped:wrapped.toString('base64'),ct:ct.toString('base64')}));
  }finally{aes.fill(0);plain.fill(0)}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(!ownerRequest(process.env))throw Error('Forbidden');
    const envelope=wrapKeys(process.env.PRIVATE_PUBLIC_KEY,process.env.PRIVATE_NONCE,[process.env.LINKFORGE_DATA_KEY,process.env.LINKFORGE_DATA_KEY_NEXT],
      {runId:process.env.GITHUB_RUN_ID});
    // A workflow command: the job's check run gets one notice annotation that the dashboard reads (base64url: no escaping needed).
    console.log(`::notice title=${TITLE}::${envelope}`);
  }catch{
    console.error('Private access could not be prepared. No secret was printed.');
    process.exitCode=1;
  }
}
