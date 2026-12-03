// Real, pinned Google SDK and transport; synthetic loopback bytes only.
// Runs on CI Node22 and the actual Google Node24 runtime, never against GCS.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {defaultMaxListeners} from 'node:events';
import {setImmediate as tick,setTimeout as delay} from 'node:timers/promises';
import {Storage,CRC32C} from '@google-cloud/storage';
import {teenyRequest} from 'teeny-request';
import {spawnSync} from 'node:child_process';

const bytes=Buffer.alloc(2_369_405,0x5a),crc=new CRC32C();crc.update(bytes);
let server,storage,base,cancelled=0,warnings=0,lateRequests=0;
const onWarning=w=>{if(w.name==='MaxListenersExceededWarning')warnings++;};
before(async()=>{
 assert.equal(defaultMaxListeners,10);
 const check=spawnSync(process.execPath,[new URL('./patch-storage-transport.mjs',import.meta.url).pathname,'--check'],{encoding:'utf8'});
 assert.equal(check.status,0,check.stderr);
 process.on('warning',onWarning);
 server=createServer((req,res)=>{
  const path=req.url||'';
  if(path.includes('unavailable')){res.writeHead(503);res.end('synthetic unavailable');return;}
  const respond=()=>{
   if(res.destroyed)return;
   res.writeHead(200,{'content-length':bytes.length,'x-goog-hash':`crc32c=${path.includes('bad-crc')?'AAAAAA==':crc.toString()}`,'x-goog-stored-content-encoding':'identity'});
   if(path.includes('slow')||path.includes('late')){
    res.write(bytes.subarray(0,32768));res.once('close',()=>cancelled++);
   }else if(path.includes('truncated')){res.write(bytes.subarray(0,32768));setImmediate(()=>res.destroy());}
   else res.end(bytes);
  };
  if(path.includes('late')){lateRequests++;setTimeout(respond,60);}else respond();
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 base=`http://127.0.0.1:${server.address().port}`;
 storage=new Storage({apiEndpoint:base,projectId:'offline-goodbrief-test',retryOptions:{autoRetry:false}});
});
after(async()=>{
 await tick();process.removeListener('warning',onWarning);
 server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
 assert.equal(warnings,0,'Do not suppress the upstream listener warning');
 assert.equal(defaultMaxListeners,10);
});
test('parallel SDK downloads retain exact bytes and default CRC32c checks',async()=>{
 await Promise.all(Array.from({length:12},async()=>{
  const [result]=await storage.bucket('fixture').file('full').download();
  assert.deepEqual(result,bytes);
 }));
});
test('SDK rejects checksum mismatch and truncated upstream instead of returning partial content',async()=>{
 await assert.rejects(storage.bucket('fixture').file('bad-crc').download(),e=>e.code==='CONTENT_DOWNLOAD_MISMATCH');
 await assert.rejects(storage.bucket('fixture').file('truncated').download());
});
test('HTTP failures still reject with the real provider status',async()=>{
 await assert.rejects(storage.bucket('fixture').file('unavailable').download(),e=>e.code===503);
});
test('downstream cancellation closes the upstream response',async()=>{
 const previous=cancelled,stream=storage.bucket('fixture').file('slow').createReadStream();
 stream.on('error',()=>{});await once(stream,'data');stream.destroy();
 for(let i=0;i<100&&cancelled===previous;i++)await delay(10);
 assert.equal(cancelled,previous+1);
});
test('response arriving after early cancellation is destroyed, not left open',async()=>{
 const previous=cancelled,seen=lateRequests;
 const stream=teenyRequest({uri:`${base}/late`,method:'GET'});
 stream.on('error',()=>{});stream.resume();
 for(let i=0;i<100&&lateRequests===seen;i++)await delay(1);
 assert.equal(lateRequests,seen+1);stream.destroy();
 for(let i=0;i<100&&cancelled===previous;i++)await delay(10);
 assert.equal(stream.destroyed,true);assert.equal(cancelled,previous+1);
});
test('response-before-reader and callback requests retain their contracts',async()=>{
 const stream=teenyRequest({uri:`${base}/full`,method:'GET'});
 await once(stream,'response');
 const chunks=[];for await(const chunk of stream)chunks.push(chunk);
 assert.deepEqual(Buffer.concat(chunks),bytes);
 await new Promise((resolve,reject)=>teenyRequest({uri:`${base}/full`,method:'GET'},(err,res,body)=>{
  if(err)return reject(err);
  try{assert.equal(res.statusCode,200);assert.equal(body.length,bytes.length);resolve();}catch(e){reject(e);}
 }));
});
