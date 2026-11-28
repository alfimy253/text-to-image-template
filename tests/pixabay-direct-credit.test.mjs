import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { harness } from './studio-render-harness.mjs';

globalThis.crypto ||= webcrypto;

const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);

function photo(id) {
	return {
		id,
		pageURL: `https://pixabay.com/photos/id-${id}/`,
		user: 'Artist',
		tags: 'garden flowers',
		largeImageURL: `https://cdn.pixabay.com/photo/${id}.png`,
		previewURL: `https://cdn.pixabay.com/photo/${id}_150.png`,
		imageWidth: 1280,
		imageHeight: 720
	};
}

/*
 * The direct (browser-first) Pixabay import claims one credit unit per
 * scene. Finding 1's contract: the unit settles on the GALLERY verdict -
 * delivered=1 only after insertStockScene accepted the asset, delivered=0
 * (a refund) when the download failed, the flow was cancelled, or the
 * gallery refused the scene.
 */
function makeStudio(t, options = {}) {
	const app = harness();
	const { w } = app;
	t.after(() => w.close());
	const claims = [];
	const settles = [];
	const callOrder = [];
	const previous = w.fetch;
	w.Blob = Blob;
	w.fetch = async (input, init = {}) => {
		const url = new URL(String(input), 'https://studio.test');
		if (url.pathname === '/api/media/config') {
			callOrder.push('config');
			return Response.json({
				success: true, direct: true, apiOrigin: 'https://pixabay.com', assetHosts: ['cdn.pixabay.com'],
				key: 'browser-key', perPage: 14, imageResults: 8, videoResults: 6,
				maxImageBytes: 8 * 1024 * 1024, maxVideoBytes: 16 * 1024 * 1024,
				claimPath: '/api/media/claim', settlePath: '/api/media/settle'
			});
		}
		if (url.pathname === '/api/media/claim') {
			callOrder.push('claim');
			const body = init.body ? JSON.parse(init.body) : {};
			claims.push(body);
			return Response.json({ success: true, claimId: 'claim-' + claims.length, granted: Number(body.count) || 1, credits: null });
		}
		if (url.pathname === '/api/media/settle') {
			callOrder.push('settle');
			const body = init.body ? JSON.parse(init.body) : {};
			settles.push(body);
			return Response.json({ success: true, settled: true, refunded: Math.max(0, 1 - Number(body.delivered)) });
		}
		if (url.hostname === 'pixabay.com' && (url.pathname === '/api/' || url.pathname === '/api/videos/')) {
			callOrder.push('provider-search');
			if (options.hangSearchUntilAbort) {
				/* Hold the provider answer so only an abort can end this attempt. */
				return new Promise((resolve, reject) => {
					const signal = init && init.signal;
					const timer = setTimeout(() => resolve(Response.json({ totalHits: 1, hits: [photo(41)] })), 15000);
					if (signal) {
						signal.addEventListener('abort', () => {
							clearTimeout(timer);
							const error = new Error('The operation was aborted');
							error.name = 'AbortError';
							reject(error);
						}, { once: true });
					}
				});
			}
			return Response.json({ totalHits: 1, hits: [photo(41)] });
		}
		if (url.hostname === 'cdn.pixabay.com') {
			callOrder.push('cdn-download');
			if (options.assetReject) throw new TypeError('Failed to fetch');
			return new Response(png, { headers: { 'Content-Type': 'image/png' } });
		}
		/* The same-origin Worker fallback the direct path defers to. */
		if (url.pathname === '/api/media/search') {
			callOrder.push('worker-search');
			return Response.json({ success: true, provider: 'pixabay', per_page: 14, page: 1, totalHits: 1, hits: [photo(41)] });
		}
		if (url.pathname === '/api/media/asset') {
			callOrder.push('worker-asset');
			return new Response(png, { headers: { 'Content-Type': 'image/png' } });
		}
		return previous(input, init);
	};
	return { w, claims, settles, callOrder };
}

function primeSingleScene(w) {
	w.addVideoAccordion();
	const project = w.__VIDEO_PROJECTS[0];
	project.imagePrompts = ['pixabay:{"q":"garden flowers","type":"image","index":0,"scene":0}'];
	return project;
}

test('a delivered direct scene settles its claimed unit only after the gallery accepted it', async (t) => {
	const { w, claims, settles, callOrder } = makeStudio(t);
	const project = primeSingleScene(w);
	await w.retryImagePromptFlow(1);
	assert.deepEqual(claims, [{ count: 1 }], 'one unit is claimed per scene');
	assert.equal(project.assets.length, 1, 'the scene landed in the gallery');
	assert.equal(project.assets[0].kind, 'image');
	assert.equal(project.assets[0].stockSource.provider, 'pixabay');
	assert.deepEqual(settles, [{ claimId: 'claim-1', delivered: 1 }], 'the unit settles as delivered after insertion');
	assert.ok(callOrder.indexOf('settle') > callOrder.indexOf('cdn-download'), 'settlement follows the download');
});

test('a gallery that refuses the scene refunds the claimed unit instead of charging it', async (t) => {
	const { w, claims, settles } = makeStudio(t);
	w.addVideoAccordion();
	const project = w.__VIDEO_PROJECTS[0];
	/* A full still gallery: MAX_IMAGE_UPLOADS photos already imported. */
	for (let index = 0; index < 25; index++) {
		project.assets.push({ kind: 'image', sceneIndex: index, imagePromptFlowId: 'prefill', stockFilename: 'prefill-' + index, url: 'blob:prefill-' + index });
	}
	project.imagePrompts = ['pixabay:{"q":"garden flowers","type":"image","index":0,"scene":0}'];
	await w.retryImagePromptFlow(1);
	assert.deepEqual(claims, [{ count: 1 }]);
	assert.equal(project.assets.length, 25, 'the full gallery did not grow');
	assert.match(project._lastMediaError, /gallery is full/i);
	assert.deepEqual(settles, [{ claimId: 'claim-1', delivered: 0 }], 'the refused insertion refunds the unit');
	assert.match(String(project._lastMediaError || ''), /gallery is full/i, 'the gallery verdict is reported');
	assert.equal(w.__IMAGE_AUTO_RETRY_LOG.filter((entry) => entry.event === 'scheduled').length, 0, 'a gallery verdict arms no automatic retry');
});

test('a cancelled flow refunds the claimed unit', async (t) => {
	const { w, claims, settles } = makeStudio(t, { hangSearchUntilAbort: true });
	const project = primeSingleScene(w);
	const flow = w.retryImagePromptFlow(1);
	for (let i = 0; i < 400 && !claims.length; i++) await new Promise((resolve) => setTimeout(resolve, 5));
	assert.deepEqual(claims, [{ count: 1 }], 'the unit was claimed before the cancellation');
	project._imageBatchController.abort();
	await flow;
	assert.equal(project.assets.length, 0, 'nothing was imported after the cancellation');
	assert.deepEqual(settles, [{ claimId: 'claim-1', delivered: 0 }], 'the aborted attempt refunds the unit');
});

test('a failed browser download refunds the unit before the Worker fallback meters itself', async (t) => {
	const { w, claims, settles, callOrder } = makeStudio(t, { assetReject: true });
	const project = primeSingleScene(w);
	await w.retryImagePromptFlow(1);
	assert.deepEqual(claims, [{ count: 1 }]);
	assert.deepEqual(settles, [{ claimId: 'claim-1', delivered: 0 }], 'the failed download refunds the browser unit');
	assert.equal(project.assets.length, 1, 'the same-origin Worker fallback still delivered the scene');
	assert.ok(
		callOrder.indexOf('settle') < callOrder.indexOf('worker-search'),
		'the refund is settled before the fallback starts metering'
	);
	assert.equal(settles.length, 1, 'the fallback path settles no second browser unit');
});
