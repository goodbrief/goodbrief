// Temporary, exact-byte repair for googleapis/google-cloud-node#9185.
// No dependency/version/lifecycle-hook change. Keep callback/multipart/auth and
// SDK checksum validation intact; repair only overlapping stream ownership.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';

const root=new URL('../',import.meta.url);
const require=createRequire(new URL('package.json',root));
const manifest=require('teeny-request/package.json');
const storageManifest=JSON.parse(readFileSync(new URL('node_modules/@google-cloud/storage/package.json',root),'utf8'));
const path=require.resolve('teeny-request');
const storageRequire=createRequire(require.resolve('@google-cloud/storage'));
if(storageManifest.version!=='8.4.0'||manifest.version!=='11.1.1'||storageRequire.resolve('teeny-request')!==path)
 throw new Error('Storage transport graph changed; review and retire/update the narrow repair');
const upstreamHash='825127b20d737ec064bc41b42f12178913fed45f8ef0edc1c253cfd317e110f9';
const upstream=`        let responseStream;
        requestStream.once('reading', () => {
            if (responseStream) {
                (0, stream_1.pipeline)(responseStream, requestStream, () => { });
            }
            else {
                requestStream.once('response', () => {
                    (0, stream_1.pipeline)(responseStream, requestStream, () => { });
                });
            }
        });
        options.compress = false;
        teenyRequest.stats.requestStarting();
        fetch(uri, options).then(res => {
            teenyRequest.stats.requestFinished();
            responseStream = res.body;
            responseStream.on('error', (err) => {
                requestStream.emit('error', err);
            });
            const response = fetchToRequestResponse(options, res);
            requestStream.emit('response', response);
        }, err => {
            teenyRequest.stats.requestFinished();
            requestStream.emit('error', err);
        });`;
const repaired=`        let responseStream;
        // GoodBrief: a bridge, not a second pipeline owner of node-fetch's body.
        // Preserve backpressure, original errors and downstream cancellation.
        requestStream.once('close', () => responseStream?.destroy());
        const connect = () => {
            if (requestStream.destroyed) responseStream?.destroy();
            else responseStream.pipe(requestStream);
        };
        requestStream.once('reading', () => {
            if (responseStream) connect();
            else requestStream.once('response', connect);
        });
        options.compress = false;
        teenyRequest.stats.requestStarting();
        fetch(uri, options).then(res => {
            teenyRequest.stats.requestFinished();
            responseStream = res.body;
            responseStream.on('error', (err) => requestStream.destroy(err));
            responseStream.once('close', () => {
                if (!responseStream.readableEnded && !requestStream.destroyed) {
                    const err = new Error('Premature close');
                    err.code = 'ERR_STREAM_PREMATURE_CLOSE';
                    requestStream.destroy(err);
                }
            });
            if (requestStream.destroyed) { responseStream.destroy(); return; }
            const response = fetchToRequestResponse(options, res);
            requestStream.emit('response', response);
        }, err => {
            teenyRequest.stats.requestFinished();
            requestStream.destroy(err);
        });`;
const hash=value=>createHash('sha256').update(value).digest('hex');
const source=readFileSync(path,'utf8');
const restored=source.includes(repaired)?source.replace(repaired,upstream):source;
if(hash(restored)!==upstreamHash || restored.split(upstream).length!==2)
 throw new Error('Unexpected transport bytes; refusing to patch');
const expected=restored.replace(upstream,repaired);
if(source!==restored&&source!==expected)throw new Error('Unexpected repaired transport bytes');
if(process.argv.includes('--check')){
 if(source!==expected)throw new Error('Storage transport repair missing');
}else if(process.argv.includes('--apply')){
 if(source!==expected)writeFileSync(path,expected);
}else throw new Error('Choose --apply or --check');
console.log('Verified exact Storage streaming-bridge repair');
