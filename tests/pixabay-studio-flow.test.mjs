import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { harness } from './studio-render-harness.mjs';
import { handleGenerateImagePrompts } from '../src/modules/image-prompts.ts';
import { handleImageBinary, handleImageBatch } from '../src/modules/image-batch.ts';
import { handlePixabayApi } from '../src/modules/pixabay.ts';
globalThis.crypto ||= webcrypto;
const png = Uint8Array.from([137,80,78,71,13,10,26,10,1,2,3,4]);
let sequence = 0;
function setup(t, options = {}) {
	const app = harness(); const { w } = app;
	t.after(() => w.close());
	const native = globalThis.fetch; const calls = [];
	const plannerCalls = [];
	const env = { PIXABAY_API_KEY: 'browser-fixture-' + ++sequence, AI: { async run(model, input) {
		assert.equal(model, 'text-planner'); plannerCalls.push(input.prompt);
		const slots = JSON.parse(input.prompt.match(/Requested slots of \d+ total: ([^\n]+)/)[1]);
		return { response: { scenes: slots.map(slot => ({ type: slot.type, keywords: 'garden flowers ' + slot.scene })) } };
	} } };
	globalThis.fetch = async (input) => {
		const url = new URL(String(input)); calls.push(url);
		if (url.pathname.startsWith('/api/')) {
			/* The fixed plan asks Pixabay for 14 upstream results per page. */
			const ids = url.searchParams.has('id') ? [Number(url.searchParams.get('id'))] : Array.from({ length: 14 }, (_, i) => (Number(url.searchParams.get('page') || 1) - 1) * 14 + i + 1);
			const video = url.pathname.includes('videos');
			return Response.json({ totalHits: 100, hits: ids.map(id => ({ id, pageURL: `https://pixabay.com/${video ? 'videos' : 'photos'}/id-${id}/`, user: 'Artist', tags: 'flowers',
				largeImageURL: `https://cdn.pixabay.com/photo/${id}.png`, previewURL: `https://cdn.pixabay.com/photo/${id}_150.png`, imageWidth: 1280, imageHeight: 720,
				duration: 2, videos: { small: { url: `https://cdn.pixabay.com/video/${id}.mp4`, thumbnail: `https://cdn.pixabay.com/video/${id}.jpg`, width: 1280, height: 720, size: 12 } }
			})) });
		}
		return url.pathname.endsWith('.mp4')
			? new Response(Uint8Array.from([0,0,0,24,102,116,121,112,105,115,111,109]), { headers: { 'Content-Type': 'video/mp4' } })
			: new Response(png, { headers: { 'Content-Type': 'image/png' } });
	};
	t.after(() => { globalThis.fetch = native; });
	const previous = w.fetch;
	const credit = { consume: async n => ({ allowed: true, granted: n }), refund: async () => null };
	w.Blob = Blob;
	w.AudioContext = class {
		constructor() { this.state = 'running'; }
		decodeAudioData() { return Promise.resolve({ duration: 1, sampleRate: 8000, length: 8000, numberOfChannels: 1, getChannelData: () => new Float32Array(8000) }); }
	};
	// Upload/probe events at the browser edge; the real import and renderer code still runs.
	w.HTMLMediaElement.prototype.load = function () { queueMicrotask(() => this.dispatchEvent(new w.Event('loadedmetadata'))); };
	/*
	 * jsdom's <video> has no videoWidth, so every imported clip would look
	 * undecodable and the export would burn CLIP_READY_TIMEOUT_MS per clip.
	 * The browser presents frames for a playing clip; the harness says the
	 * same thing with dimensions, exactly like the timeline-editor harness.
	 */
	Object.defineProperty(w.HTMLMediaElement.prototype, 'videoWidth', { configurable: true, get: () => 1280 });
	Object.defineProperty(w.HTMLMediaElement.prototype, 'videoHeight', { configurable: true, get: () => 720 });
	try {
		Object.defineProperty(w.HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 1280 });
		Object.defineProperty(w.HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 720 });
	} catch (videoDimError) { /* older jsdom without HTMLVideoElement */ }
	const srcDescriptor = Object.getOwnPropertyDescriptor(w.HTMLMediaElement.prototype, 'src');
	Object.defineProperty(w.HTMLMediaElement.prototype, 'src', {
		configurable: true, get() { return srcDescriptor.get.call(this); },
		set(value) { srcDescriptor.set.call(this, value); queueMicrotask(() => this.dispatchEvent(new w.Event('loadedmetadata'))); }
	});
	w.fetch = async (input, init = {}) => {
		const url = new URL(String(input), 'https://studio.test');
		const request = new Request(url, { ...init, signal: undefined });
		if (url.pathname === '/api/pipeline-capabilities') return Response.json({ version: 261, binaryImages: options.binaryImages !== false, compactPrompts: true, imageChunks: 2, imageSlots: 6, mediaProvider: 'pixabay' });
		if (url.pathname === '/api/image-prompts') return handleGenerateImagePrompts(request, env, 'text-planner');
		if (url.pathname === '/api/image') return handleImageBinary(request, env, credit);
		if (url.pathname === '/api/image-batch') return handleImageBatch(request, env, credit, {waveIntervalMs:0});
		if (url.pathname.startsWith('/api/media/')) return handlePixabayApi(request, env);
		if (url.pathname === '/api/voiceover') return new Response(Uint8Array.from([255,251,144,100,1,2]), { headers: { 'Content-Type': 'audio/mpeg' } });
		return previous(input, init);
	};
	/*
	 * The real page ships the timeline-editor bundle next to the studio, and
	 * Quick Batch rows run inside its table-media lock. The studio-only harness
	 * provides the same contract: the lock is free, so the row's work runs
	 * immediately. Every other timeline API stays absent exactly as before,
	 * because each call site in the studio bundle guards it with a typeof
	 * check.
	 */
	w.__TIMELINE_EDITOR__ = {
		runWithTableMediaLock: (_id, work) => work()
	};
	/*
	 * The individual media-retry ladder keeps its production policy (7
	 * retries, exponential waits); only the wall-clock waits collapse, the
	 * same override the other Quick Batch harnesses install. The policy still
	 * advertises the real attempt count, which the assertions depend on.
	 */
	w.__MEDIA_ITEM_RETRY_TIMING = { maxRetries: 7, backoffMs: 0, uiCheckMs: 0 };
	return { ...app, calls, plannerCalls };
}
async function deadline(promise, milliseconds = 20000) {
	let timer;
	try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('flow deadline exceeded')), milliseconds); })]); }
	finally { clearTimeout(timer); }
}

test('Quick Batch recreates Pixabay search -> image imports -> slides -> Actions -> browser MP4', async t => {
	const { w, calls, stats } = setup(t);
	while (w.__BATCH_ROWS.length) w.removeBatchRow(w.__BATCH_ROWS[0].id);
	const row = w.addBatchRow({ script: 'Yellow flowers in the garden.', minutes: 1, orientation: 'portrait', resolution: 720 });
	await deadline(w.runBatchRow(row));
	assert.equal(w.batchRowFinished(row), true);
	/* FINAL MEDIA CAP: every script length plans 14 scenes (8 photos + 6 clips). */
	assert.equal(row.images.length, 14); assert.equal(row.slides.length, 14);
	assert.equal(row.slides.filter(s => s.type === 'mp4').length, 6);
	assert.equal(row.slides.reduce((frames, slide) => frames + Math.round(slide._partialSec * 30), 0), 30, 'all six clips fit within the 1s test narration');
	assert.ok(row.prompts.every(p => p.startsWith('pixabay:')));
	const element = w.document.querySelector(`[data-batch-row="${row.id}"]`);
	assert.ok(element.querySelector('[data-batch-action="preview"]'));
	assert.ok(element.querySelector('[data-batch-action="export"]'));
	assert.ok(element.querySelector('[data-batch-action="edit"]'));
	assert.ok(calls.filter(u => u.pathname === '/api/').every(u => u.searchParams.get('per_page') === '14'));
	await deadline(w.exportBatchRow(row.id));
	assert.ok(stats().encoded > 0, 'shared VideoEncoder was exercised');
	assert.ok(stats().frameDurations.every(d=>d===33333), 'muxer must retain the last frame duration');
	assert.ok(w.__lastRenderBlob?.size > 0, 'mocked muxer output reaches the download path');
});

test('editor accordion removes the manual image prompt/search panel but retains media gallery and uploads', t => {
	const { w } = setup(t); w.addVideoAccordion();
	for (const id of ['va-ai-prompt-1', 'va-ai-btn-1', 'va-stock-type-1', 'va-ai-results-1']) assert.equal(w.document.getElementById(id), null);
	assert.ok(w.document.getElementById('va-gallery-1'));
	assert.ok(w.document.getElementById('va-upload-btn-1'));
	assert.ok(w.document.getElementById('va-ai-status-1'));
});

test('editor automatic LLM-keyword flow imports eight photos and six videos in scene order, then exports', async t => {
	const { w, stats, plannerCalls } = setup(t); w.addVideoAccordion(); const project = w.__VIDEO_PROJECTS[0];
	project.script = 'Opening flowers. Entire middle gardening idea. Closing garden.';
	project._seoTopic = 'yellow flowers'; project._seoMinutes = 1; project._imageFlowActive = true;
	project.selectedSeoSet = { longTail: 'yellow flowers', short: ['garden', 'flowers', 'yellow', 'plants'] };
	await deadline(w.startImagePromptFlow(1));
	assert.equal(project.assets.length, 14);
	assert.equal(project.aiImagesDone, 14);
	assert.ok(project.assets.every(a => a.stockSource?.provider === 'pixabay'));
	assert.equal(project._imageFlowActive, false);
	assert.equal(project.assets.filter(a => a.kind === 'mp4').length, 6);
	assert.deepEqual(Array.from(project.assets, a => a.sceneIndex), Array.from({ length: 14 }, (_, i) => i));
	assert.ok(plannerCalls.every(prompt => prompt.includes(project.script)));
	await deadline(w.runGenerationQueue());
	assert.equal(project.status, 'done'); assert.ok(stats().encoded > 0);
});

test('rerunning editor planning replaces prior automatic media rather than accumulating fourteen scenes', async t => {
	const {w}=setup(t); w.addVideoAccordion(); const project=w.__VIDEO_PROJECTS[0];
	project.script='Gardens and flowers bring communities together.'; project._seoTopic='garden'; project._seoMinutes=1;
	project._imageFlowActive=true; await deadline(w.startImagePromptFlow(1));
	const prior=project.assets.map(a=>a.url);
	project._imageFlowActive=true; await deadline(w.startImagePromptFlow(1));
	assert.equal(project.assets.length,14); assert.equal(project.assets.filter(a=>a.kind==='mp4').length,6);
	assert.ok(project.assets.every(a=>!prior.includes(a.url)));
});
test('planned editor export refuses a missing required clip instead of silently making a photo-only video', async t => {
	const {w}=setup(t); w.addVideoAccordion(); const project=w.__VIDEO_PROJECTS[0];
	project.script='Garden conservation.'; project._seoTopic='garden'; project._seoMinutes=1;
	project._imageFlowActive=true; await deadline(w.startImagePromptFlow(1));
	const clip=project.assets.find(a=>a.kind==='mp4'); project.assets=project.assets.filter(a=>a!==clip);
	await deadline(w.runGenerationQueue());
	assert.equal(project.status,'error');
});

test('legacy NDJSON editor delivery also probes six clips and restores planned scene order', async t => {
	const {w}=setup(t,{binaryImages:false}); w.addVideoAccordion(); const project=w.__VIDEO_PROJECTS[0];
	project.script='Gardening connects the whole community.'; project._seoTopic='garden'; project._seoMinutes=1;
	project._imageFlowActive=true; await deadline(w.startImagePromptFlow(1));
	assert.equal(project.assets.length,14); assert.equal(project.assets.filter(a=>a.kind==='mp4').length,6);
	assert.deepEqual(Array.from(project.assets,a=>a.sceneIndex),Array.from({length:14},(_,i)=>i));
});

function audioBufferFixture(){return {sampleRate:8000,numberOfChannels:1,length:1024,getChannelData:()=>new Float32Array(1024)}}
test('a stuck audio encoder queue fails within its deadline and closes the encoder', async t=>{
 const {w}=harness();t.after(()=>w.close());let closed=false;
 let clock=0;w.Date.now=()=>{clock+=8000;return clock};
 w.AudioEncoder=class {constructor(){this.state='unconfigured';this.encodeQueueSize=0}configure(){this.state='configured'}encode(){this.encodeQueueSize=99}close(){closed=true;this.state='closed'}};
 await assert.rejects(w.encodeAudioTrack(audioBufferFixture(),1,64000),/audio encoder stopped accepting/);assert.equal(closed,true);
});
test('a never-settling audio flush is bounded and closes its encoder', async t=>{
 const {w}=harness();t.after(()=>w.close());let closed=false;
 const native=w.setTimeout.bind(w);w.setTimeout=(fn,ms,...args)=>native(fn,ms===30000?2:ms,...args);
 w.AudioEncoder=class {constructor(){this.state='unconfigured';this.encodeQueueSize=0}configure(){this.state='configured'}encode(){}flush(){return new Promise(()=>{})}close(){closed=true;this.state='closed'}};
 await assert.rejects(w.encodeAudioTrack(audioBufferFixture(),0.1,64000),/Finalizing audio took longer/);assert.equal(closed,true);
});
test('unsupported audio configuration still closes the created encoder', async t=>{
 const {w}=harness();t.after(()=>w.close());let closed=false;
 w.AudioEncoder=class {constructor(){this.state='unconfigured'}configure(){throw new Error('unsupported codec')}close(){closed=true;this.state='closed'}};
 await assert.rejects(w.encodeAudioTrack(audioBufferFixture(),0.1,64000),/unsupported codec/);assert.equal(closed,true);
});
test('Quick Batch keeps delivered media and does not mark a partial 14-scene plan complete', async t => {
	const { w } = setup(t);
	while (w.__BATCH_ROWS.length) w.removeBatchRow(w.__BATCH_ROWS[0].id);
	/* At least ten words: the Generate click path (unlike a direct runBatchRow
	 * call) drops rows shorter than WORD_COUNT_MIN, so the recovery pass below
	 * must keep this row eligible for regeneration. */
	const row = w.addBatchRow({ script: 'Short garden flowers connect neighbors across the whole busy street.', minutes: 1 });
	const nativeFetch = w.fetch;
	let injectFailure = true;
	let simulatedFailures = 0;
	w.fetch = async (input, init = {}) => {
		const url = new URL(String(input), 'https://studio.test');
		if (url.pathname === '/api/image' || url.pathname === '/api/image-batch') {
			const body = JSON.parse(String(init.body || '{}'));
			/* Session 331: scene 0 is addressed by its own token, not by a model keyword. */
			let scene = null;
			try { scene = JSON.parse(String(body.prompt || '').slice(8)).scene; } catch (_) { scene = null; }
			if (injectFailure && scene === 0) {
				simulatedFailures++;
				return Response.json({ error: 'Pixabay search is unavailable (TypeError: simulated redirect failure)', kind: 'transient', requestId: 'simulated-table-search-failure' }, { status: 502 });
			}
		}
		return nativeFetch(input, init);
	};

	await deadline(w.runBatchRow(row), 30000);
	/* FINAL RULE: only the individually failed scene is retried seven times.
	 * The other thirteen successful imports, object URLs and filenames stay put. */
	assert.equal(simulatedFailures, 8, 'one initial item pass plus seven individual retries');
	assert.equal(row.images.length, 13, 'successful media is never reset by a failed item retry');
	assert.equal(w.batchRowFinished(row), false, 'one missing scene cannot enable the Actions buttons');
	assert.equal(row.stage, 'ready');
	assert.equal(row.error, '');

	/* Quick Batch has no scene-only retry control. Generate reruns the
	 * unfinished row; after the simulated outage clears it must complete. */
	injectFailure = false;
	w.document.querySelector('[data-layout="table"]').click();
	w.document.getElementById('top-generate').click();
	await deadline((async () => {
		while (!w.batchRowFinished(row)) await new Promise(resolve => setTimeout(resolve, 10));
	})(), 30000);
	assert.equal(w.batchRowFinished(row), true);
	assert.equal(row.images.length, 14);
});

test('Quick Batch refuses an undecodable photo instead of marking the row ready', async t=>{
 const {w}=harness();t.after(()=>w.close());w.Image.prototype.decode=()=>Promise.reject(new Error('bad image'));
 const row={id:1,audio:{duration:1}};
 await assert.rejects(w.buildBatchSlides(row,[{blob:new Blob(['bad'],{type:'image/jpeg'}),url:'blob:broken'}]),/could not be decoded/);
});

test('a clip whose play() never settles falls back to seek capture instead of hanging',async t=>{
 const {w}=harness();t.after(()=>w.close());
 const native=w.setTimeout.bind(w);w.setTimeout=(fn,ms,...args)=>native(fn,ms===5000?2:ms,...args);
 const video=w.document.createElement('video');Object.defineProperty(video,'videoWidth',{value:640});Object.defineProperty(video,'videoHeight',{value:360});video.play=()=>new Promise(()=>{});
 assert.equal(await deadline(w.prepareClip(video),1000),true);
});
test('editor preparation rejects a photo decode that never settles',async t=>{
 const {w}=harness();t.after(()=>w.close());w.addVideoAccordion();
 const native=w.setTimeout.bind(w);w.setTimeout=(fn,ms,...args)=>native(fn,ms===10000?2:ms,...args);
 w.Image.prototype.decode=()=>new Promise(()=>{});
 w.__VIDEO_PROJECTS[0].assets.push({kind:'image',url:'blob:stalled'});
 await assert.rejects(deadline(w.prepareVideo(1),1000),/Editor photo decoding timed out/);
});

test('the worker ladder recovers from a transient empty planner reply (Session 331: the script plan needs no model)', async t => {
	const { w } = setup(t);
	let firstChunkCalls = 0;
	const flakyEnv = {
		PIXABAY_API_KEY: 'px-retry-key',
		AI: {
			run: async (_m, input) => {
				const slots = JSON.parse(input.prompt.match(/Requested slots of \d+ total: ([^\n]+)/)[1]);
				if (slots[0].scene === 0) {
					firstChunkCalls += 1;
					if (firstChunkCalls === 1) {
						/* Simulate an 8B model returning no usable scene at all on attempt 0. */
						return { response: JSON.stringify({ scenes: [] }) };
					}
				}
				return { response: JSON.stringify({
					scenes: slots.map((s) => ({ scene: s.scene, type: s.type, keywords: `garden scene ${s.scene}` }))
				}) };
			}
		}
	};
	const response = await handleGenerateImagePrompts(new Request('https://studio.test/api/image-prompts', {
		method: 'POST',
		body: JSON.stringify({
			topic: 'garden', minutes: 1, style: 'Documentary',
			script: 'Grow fresh food together in a sunny neighborhood garden.',
			sceneTotal: 14,
			batch: { offset: 0, count: 3, total: 14, attempt: 0, previous: [] }
		})
	}), flakyEnv, 'text-planner');
	assert.equal(response.status, 200, 'the ladder answers instead of failing the request');
	const data = await response.json();
	assert.equal(data.success, true);
	assert.equal(data.prompts.length, 3);
	assert.equal(firstChunkCalls, 2, 'chunk 0 fails once and succeeds on the worker ladder');
	assert.equal(data.attempts, 2, 'the failed reply cost one extra attempt inside the same request');
});

test('a missing Pixabay API key reports the real configuration error, not a fake "server busy, then continue" stop', async t => {
	const { w } = setup(t);
	let imageRequests = 0;
	const baseFetch = w.fetch;
	w.fetch = async (input, init = {}) => {
		const url = new URL(String(input), 'https://studio.test');
		if (url.pathname === '/api/media/config') {
			return Response.json({ success: false, direct: false, key: '', error: 'Pixabay API key is not configured' });
		}
		if (url.pathname === '/api/image' || url.pathname === '/api/image-batch') {
			imageRequests += 1;
			/* Byte-for-byte what the media endpoint answers without the key (verified on wrangler dev). */
			return new Response(JSON.stringify({ error: 'Pixabay API key is not configured' }), {
				status: 503,
				headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
			});
		}
		return baseFetch(input, init);
	};
	/* Compress the client's bounded retry waits so the three rounds finish fast. */
	const native = w.setTimeout.bind(w);
	w.setTimeout = (fn, ms, ...args) => native(fn, ms >= 500 && ms <= 5000 ? 5 : ms, ...args);

	w.addVideoAccordion();
	const project = w.__VIDEO_PROJECTS[0];
	project._seoTopic = 'garden';
	project._seoMinutes = 1;
	project.script = 'Grow fresh food together in a sunny neighborhood garden.';
	project._imageFlowActive = true;
	await deadline(w.startImagePromptFlow(1));

	const statusText = w.document.getElementById('va-ai-status-1').textContent;
	assert.equal(project.assets.length, 0, 'no image can be imported without the key');
	assert.match(statusText, /Pixabay API key is not configured/, 'the real cause must reach the user');
	assert.doesNotMatch(statusText, /pause for about \d+ s and then continue/,
		'the flow stopped for good — it must not promise a pause-and-continue recovery');
	assert.match(statusText, /0 image\(s\) added to the gallery/);
	assert.match(statusText, /Upload Image, GIF or MP4 is enabled again/);
	assert.ok(imageRequests > 0, 'the flow did ask for images');
});


test('both layouts plan the same fourteen scenes for punctuation-separated words and emoji', async t => {
 const {w, plannerCalls} = setup(t);
 const script = 'forest🌲garden '.repeat(66);
 while (w.__BATCH_ROWS.length) w.removeBatchRow(w.__BATCH_ROWS[0].id);
 const row = w.addBatchRow({script, minutes:1});
 await deadline(w.runBatchRow(row));
 assert.equal(w.batchRowFinished(row), true); assert.equal(row.images.length,14);
 assert.ok(plannerCalls.every(prompt => prompt.includes(script)));
 w.addVideoAccordion(); const project=w.__VIDEO_PROJECTS[0];
 project.script=script; project._seoTopic='forest'; project._seoMinutes=1; project._imageFlowActive=true;
 await deadline(w.startImagePromptFlow(1));
 assert.equal(project.assets.length,14); assert.equal(project.assets.filter(a=>a.kind==='mp4').length,6);
 assert.deepEqual(Array.from(project.assets, a=>a.sceneIndex), Array.from({length:14},(_,i)=>i));
});

test('editor and Quick Batch recover from a transient HTTP 408 media-import failure with one scheduled retry', async t => {
 const {w}=setup(t); const original=w.fetch; let mediaRequests=0, failing=true, failuresLeft=1;
 w.fetch=async (input,init={})=>{
  const url=new URL(String(input),'https://studio.test');
  if (url.pathname==='/api/image'||url.pathname==='/api/image-batch') {
   mediaRequests++;
   if (failing) return Response.json({success:false,error:'Pixabay search timed out (simulated transient outage)',kind:'transient',requestId:'sim-408'},{status:408});
   if (failuresLeft-- > 0) return Response.json({success:false,error:'Pixabay search timed out (simulated transient outage)',kind:'transient',requestId:'sim-408'},{status:408});
  }
  return original(input,init);
 };
 /* Keep the scheduled retry's wait long enough for the assertions below
  * to inspect the armed state before it fires (still far under 15 s). */
 w.__IMAGE_AUTO_RETRY_TIMING={limit:2,minDelayMs:4000,maxDelayMs:5000,fallbackDelayMs:4500,tickMs:0};
 /* A long script gives every one of the 14 planned scenes its own
  * three-word Pixabay query. The shared fixture answers every query with
  * the SAME result ids, so a whole-flow retry would re-select assets other
  * scenes already imported; this run needs provider results that really
  * depend on the search terms, like the live provider. */
 const fixtureFetch=globalThis.fetch;
 const script='Community garden flower beds connect neighbors across many generations because shared seasonal vegetables, quiet shaded benches, painted fences, morning sunlight, and harvest festivals give people calm reasons for meeting, talking, trading seeds, telling stories, and slowly growing lasting friendships together through spring, summer, autumn, winter, drought, rain, and frost.';
 globalThis.fetch=async (input)=>{
  const url=new URL(String(input));
  if (url.pathname.startsWith('/api/') && !url.searchParams.has('id')) {
   const q=url.searchParams.get('q')||'';
   let seed=0; for (const ch of q) seed=(seed*31+ch.charCodeAt(0))%9973;
   const video=url.pathname.includes('videos');
   const page=Number(url.searchParams.get('page')||1);
   const ids=Array.from({length:14},(_,i)=>seed*14+(page-1)*14+i+1);
   return Response.json({totalHits:100,hits:ids.map(id=>({id,pageURL:`https://pixabay.com/${video?'videos':'photos'}/id-${id}/`,user:'Artist',tags:'flowers',
    largeImageURL:`https://cdn.pixabay.com/photo/${id}.png`,previewURL:`https://cdn.pixabay.com/photo/${id}_150.png`,imageWidth:1280,imageHeight:720,
    duration:2,videos:{small:{url:`https://cdn.pixabay.com/video/${id}.mp4`,thumbnail:`https://cdn.pixabay.com/video/${id}.jpg`,width:1280,height:720,size:12}}
   }))});
  }
  return fixtureFetch(input);
 };
 t.after(()=>{globalThis.fetch=fixtureFetch;});
 w.addVideoAccordion(); const project=w.__VIDEO_PROJECTS[0];
 project.script=script; project._seoTopic='garden'; project._seoMinutes=1; project._imageFlowActive=true;
 await deadline(w.startImagePromptFlow(1));
 /* The scene-keyword plan is computed in the browser, so a transient
  * provider failure surfaces on the media imports. Session 279 still holds:
  * the pass ENDS instead of re-asking inside the request, and the scheduled
  * flow-level retry is the only owner of the recovery - also the only owner
  * that can sit out a minutes-long rate-limit window. */
 assert.equal(project.assets.length,0);
 assert.equal(project._imageFlowActive,false);
 assert.match(w.document.getElementById('va-ai-status-1').textContent,/retry/i);
 const scheduled=w.__IMAGE_AUTO_RETRY_LOG.filter(entry=>entry.event==='scheduled');
 assert.equal(scheduled.length,1,'the failed flow armed one automatic retry');
 assert.equal(scheduled[0].missing,14,'the retry counts the scenes the flow was asked for');
 failing=false;
 await deadline((async()=>{while(project.assets.length<14)await new Promise(resolve=>setTimeout(resolve,10));})(),20000);
 assert.equal(project.assets.length,14);
 assert.ok(mediaRequests>=2,'the scheduled retry asked again and the worker answered');

 /* FINAL RULE - QUICK BATCH TABLE LAYOUT: client JS retries the failed
  * scene-plan stage silently and continues to the next pipeline. */
 failuresLeft=1; mediaRequests=0;
 while (w.__BATCH_ROWS.length) w.removeBatchRow(w.__BATCH_ROWS[0].id);
 const row=w.addBatchRow({script,minutes:1});
 await deadline(w.runBatchRow(row));
 assert.ok(mediaRequests>=2,'the client retried the failed scene-plan stage');
 assert.equal(w.batchRowFinished(row),true);
 assert.equal(row.images.length,14);
 assert.equal(row.error,'');
});

test('editor Retry Pixabay search reuses visible terms and adds a missing stock clip without re-importing successful scenes', async t => {
	const { w } = setup(t); w.addVideoAccordion(); const project = w.__VIDEO_PROJECTS[0];
	project.script = 'Garden flowers bring neighbors together in spring.';
	project._seoTopic = 'garden flowers'; project._seoMinutes = 1; project._imageFlowActive = true;
	project.selectedSeoSet = { longTail: 'garden flowers', short: ['garden', 'flowers', 'neighbors', 'spring'] };
	await deadline(w.startImagePromptFlow(1));
	assert.equal(project.assets.filter(asset => asset.kind === 'mp4').length, 6);
	const missingClip = project.assets.find(asset => asset.kind === 'mp4');
	const missingScene = missingClip.sceneIndex;
	if (missingClip.card?.parentNode) missingClip.card.parentNode.removeChild(missingClip.card);
	project.assets = project.assets.filter(asset => asset !== missingClip);
	if (missingClip.url) w.URL.revokeObjectURL(missingClip.url);
	assert.equal(project.assets.filter(asset => asset.kind === 'mp4').length, 5);

	await deadline(w.retryImagePromptFlow(1));
	const clips = project.assets.filter(asset => asset.kind === 'mp4');
	assert.equal(clips.length, 6, 'the missing clip is searched and restored to the gallery');
	assert.ok(clips.some(asset => asset.sceneIndex === missingScene), 'restored clip keeps its planned scene index');
	assert.equal(project.assets.filter(asset => asset.imagePromptFlowId === project.imagePromptFlowId).length, 14,
		'successful photos/clips remain and are not imported a second time');
	assert.equal(project.imagePromptStates[String(missingScene)].state, 'imported');
});

test('removing an MP4 card releases its object URL and detaches its probe video only at the last consumer', async t => {
	const { w } = setup(t);
	w.addVideoAccordion(); w.addVideoAccordion();
	const [first, second] = w.__VIDEO_PROJECTS;
	for (const project of [first, second]) {
		project.script = 'Gardens and flowers bring communities together across the whole neighborhood.';
		project._seoTopic = 'garden'; project._seoMinutes = 1; project._imageFlowActive = true;
	}
	await deadline(w.startImagePromptFlow(1));
	await deadline(w.startImagePromptFlow(2));
	const sharedClip = first.assets.find(a => a.kind === 'mp4');
	const otherClip = second.assets.find(a => a.kind === 'mp4');
	assert.ok(sharedClip && otherClip, 'both videos imported clips');
	assert.ok(sharedClip.url && sharedClip.videoEl, 'an imported clip owns its URL and probe video');
	/* A hand-off shares one object URL between two videos' galleries. */
	otherClip.url = sharedClip.url;

	const revoked = [];
	const nativeRevoke = w.URL.revokeObjectURL.bind(w.URL);
	w.URL.revokeObjectURL = (url) => { revoked.push(url); nativeRevoke(url); };
	t.after(() => { w.URL.revokeObjectURL = nativeRevoke; });

	/* First consumer's removal: the URL stays alive for the other video. */
	otherClip.card.querySelector('.va-card-remove').click();
	assert.ok(!second.assets.includes(otherClip), 'the clip left the second video');
	assert.ok(!revoked.includes(sharedClip.url), 'a URL another video still references is not released');

	/* Last consumer's removal: the URL is released and the probe detached. */
	sharedClip.card.querySelector('.va-card-remove').click();
	assert.ok(!first.assets.includes(sharedClip), 'the clip left the first video');
	assert.ok(revoked.includes(sharedClip.url), 'the last consumer releases the URL');
	assert.equal(sharedClip.videoEl.getAttribute('src'), null, 'the probe video is detached so the decoder drops its reference');
	assert.equal(sharedClip.card.parentNode, null, 'the card is gone from the gallery');
});

test('removing a photo card still releases its object URL immediately', async t => {
	const { w } = setup(t);
	w.addVideoAccordion(); const project = w.__VIDEO_PROJECTS[0];
	project.script = 'Gardens and flowers bring communities together across the whole neighborhood.';
	project._seoTopic = 'garden'; project._seoMinutes = 1; project._imageFlowActive = true;
	await deadline(w.startImagePromptFlow(1));
	const photo = project.assets.find(a => a.kind !== 'mp4');
	assert.ok(photo && photo.url, 'a photo asset with an object URL');
	const revoked = [];
	const nativeRevoke = w.URL.revokeObjectURL.bind(w.URL);
	w.URL.revokeObjectURL = (url) => { revoked.push(url); nativeRevoke(url); };
	t.after(() => { w.URL.revokeObjectURL = nativeRevoke; });
	photo.card.querySelector('.va-card-remove').click();
	assert.ok(!project.assets.includes(photo), 'the photo left the gallery');
	assert.ok(revoked.includes(photo.url), 'a photo URL is released on removal as before');
});
