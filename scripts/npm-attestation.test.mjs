// CI-only, credential-free regression through npm's actual bundled verifier.
// Public signed data is read, never package code/tarballs. No trust/crypto stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('bundled npm verifies keyless provenance and rejects tampering/unknown keys', {timeout:120000}, async()=>{
  assert.equal(process.versions.node,'24.22.3');
  assert.equal(execFileSync('npm',['--version'],{encoding:'utf8'}).trim(),'11.19.1');
  const root=execFileSync('npm',['root','--global'],{encoding:'utf8'}).trim();
  const require=createRequire(join(root,'npm/package.json'));
  const pacoteRequire=createRequire(require.resolve('pacote'));
  const fetchPath=pacoteRequire.resolve('npm-registry-fetch');
  const original=require(fetchPath);
  let mode='keyless',seen=0;
  const wrapped=Object.assign(async(url,opts)=>{
    const destination=new URL(String(url),'https://registry.npmjs.org');
    assert.equal(destination.origin,'https://registry.npmjs.org');
    const response=await original(url,opts);
    if(!destination.pathname.startsWith('/-/npm/v1/attestations/'))return response;
    const data=await response.json();
    const keyless=data.attestations.filter(a=>!a.bundle.dsseEnvelope.signatures[0].keyid);
    assert.ok(keyless.length>0,'Official registry must supply signed keyless provenance');
    const attestations=structuredClone(keyless);
    if(mode==='tampered') {
      const signature=attestations[0].bundle.dsseEnvelope.signatures[0];
      signature.sig=(signature.sig[0]==='A'?'B':'A')+signature.sig.slice(1);
    }
    if(mode==='unknown-key')attestations[0].bundle.dsseEnvelope.signatures[0].keyid='SHA256:untrusted-test-key';
    seen++;
    // Only the selected input changes. Real pacote/Sigstore/TUF, subject/hash,
    // registry signature, certificate and transparency-log checks still run.
    return {json:async()=>({attestations})};
  },original);
  require.cache[fetchPath].exports=wrapped;
  const directory=mkdtempSync(join(tmpdir(),'goodbrief-attestation-'));
  try {
    const {initTUF}=require('@sigstore/tuf');
    const tufCache=join(directory,'tuf');
    await initTUF({cachePath:tufCache,retry:1,timeout:20000});
    const {keys}=await original.json('https://registry.npmjs.org/-/npm/v1/keys',{fetchRetries:1,fetchTimeout:20000});
    const lock=JSON.parse(readFileSync(new URL('../api/package-lock.json',import.meta.url),'utf8'));
    const entry=lock.packages['node_modules/@peculiar/x509'];
    assert.match(entry.version,/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/);
    const pacote=require('pacote');
    const verify=()=>pacote.manifest(`@peculiar/x509@${entry.version}`,{
      registry:'https://registry.npmjs.org',cache:join(directory,'cache'),tufCache,
      integrity:entry.integrity,verifySignatures:true,verifyAttestations:true,
      fetchRetries:1,fetchTimeout:20000,
      '//registry.npmjs.org/:_keys':keys.map(k=>({...k,pemkey:`-----BEGIN PUBLIC KEY-----\n${k.key}\n-----END PUBLIC KEY-----` })),
    });
    assert.equal((await verify()).version,entry.version);
    mode='tampered';
    await assert.rejects(verify,{code:'EATTESTATIONVERIFY'});
    mode='unknown-key';
    await assert.rejects(verify,{code:'EMISSINGSIGNATUREKEY'});
    assert.equal(seen,3);
  } finally {
    require.cache[fetchPath].exports=original;
    rmSync(directory,{recursive:true,force:true});
  }
});
