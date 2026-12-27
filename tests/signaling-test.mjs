// End-to-end signaling protocol test. Uses Node's built-in WebSocket client.
// Usage: node tests/signaling-test.mjs [ws://127.0.0.1:18080/ws]
// For a TLS test: NODE_TLS_REJECT_UNAUTHORIZED=0 node tests/signaling-test.mjs wss://127.0.0.1:18443/ws

import assert from 'node:assert/strict';

const WS_URL = process.argv[2] || process.env.LANSHARE_WS || 'ws://127.0.0.1:18080/ws';

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

class Peer {
	constructor(label, suffix) {
		this.label = label;
		this.id = (suffix + '0'.repeat(24)).slice(0, 24);
		this.session = (suffix + 'f'.repeat(24)).slice(0, 24);
		this.name = label;
		this.messages = [];
		this.waiters = [];
		this.closed = null;
	}

	async connect() {
		this.ws = new WebSocket(WS_URL);
		this.ws.onmessage = (event) => {
			const msg = JSON.parse(event.data);
			this.messages.push(msg);
			this.waiters = this.waiters.filter((waiter) => {
				if (waiter.pred(msg)) {
					clearTimeout(waiter.timer);
					waiter.resolve(msg);
					return false;
				}
				return true;
			});
		};
		this.ws.onclose = (event) => {
			this.closed = { code: event.code, reason: event.reason };
		};
		await new Promise((resolve, reject) => {
			this.ws.onopen = resolve;
			this.ws.onerror = () => reject(new Error(this.label + ' websocket failed to open'));
		});
		this.send({ type: 'hello', id: this.id, session: this.session, name: this.name });
		const welcome = await this.waitFor((m) => m.type === 'welcome', 'welcome');
		assert.equal(welcome.you.id, this.id);
		return welcome;
	}

	waitFor(pred, label, timeout = 5000) {
		const existing = this.messages.find(pred);
		if (existing) {
			return Promise.resolve(existing);
		}
		return new Promise((resolve, reject) => {
			const waiter = { pred, resolve, timer: null };
			waiter.timer = setTimeout(() => {
				this.waiters = this.waiters.filter((w) => w !== waiter);
				reject(new Error(`${this.label}: timed out waiting for ${label}; got ${JSON.stringify(this.messages.map((m) => m.type))}`));
			}, timeout);
			this.waiters.push(waiter);
		});
	}

	async fresh(pred, label, action, timeout = 5000) {
		const start = this.messages.length;
		await action();
		const deadline = Date.now() + timeout;
		while (Date.now() < deadline) {
			for (let i = start; i < this.messages.length; i++) {
				if (pred(this.messages[i])) {
					return this.messages[i];
				}
			}
			await sleep(10);
		}
		throw new Error(`${this.label}: timed out waiting for fresh ${label}`);
	}

	presenceCount() {
		const presences = this.messages.filter((m) => m.type === 'presence');
		return presences.length ? presences[presences.length - 1].devices.length : -1;
	}

	send(obj) {
		this.ws.send(JSON.stringify(obj));
	}

	close() {
		this.ws.close();
	}
}

function makeOffer(id, to, kind = 'file', size = 1234, name = '测试 文件.bin') {
	return { id, to, kind, name, size };
}

const peers = [];
try {
	const a = new Peer('甲电脑', 'a1');
	const b = new Peer('乙手机', 'b2');
	const c = new Peer('丙平板', 'c3');
	peers.push(a, b, c);

	const wa = await a.connect();
	assert.equal(wa.devices.length, 1);
	await b.connect();
	await c.connect();
	await sleep(80);
	const presence = await a.waitFor((m) => m.type === 'presence' && m.devices.length === 3, 'presence with three devices');
	assert.deepEqual(new Set(presence.devices.map((d) => d.name)), new Set(['甲电脑', '乙手机', '丙平板']));
	console.log('ok - hello, welcome and realtime presence');

	// Rename propagates live.
	const renamePresence = await c.fresh(
		(m) => m.type === 'presence' && m.devices.some((d) => d.name === '乙的手机'),
		'renamed presence',
		() => b.send({ type: 'rename', name: '乙的手机' })
	);
	assert.equal(renamePresence.devices.find((d) => d.id === b.id).name, '乙的手机');
	console.log('ok - rename presence');

	// Only the selected receiver may answer an offer.
	const guardId = '101010101010101010101010';
	await b.fresh((m) => m.type === 'offer' && m.offer.id === guardId, 'guard offer at B', () => a.send({ type: 'offer', offer: makeOffer(guardId, b.id) }));
	await a.waitFor((m) => m.type === 'offerSent' && m.offer.id === guardId, 'guard offerSent');
	const forbidden = await c.fresh((m) => m.type === 'error' && m.offerId === guardId, 'forbidden accept', () => c.send({ type: 'accept', offerId: guardId }));
	assert.equal(forbidden.code, 'forbidden');
	await b.send({ type: 'decline', offerId: guardId });
	await sleep(50);

	// Offer -> accept -> signal relay -> done.
	const fileId = '111111111111111111111111';
	const acceptedByB = b.fresh((m) => m.type === 'offer' && m.offer.id === fileId, 'incoming file offer', () => a.send({ type: 'offer', offer: makeOffer(fileId, b.id) }));
	const offer = await acceptedByB;
	assert.equal(offer.offer.from, a.id);
	assert.equal(offer.offer.fromName, '甲电脑');
	const sent = await a.waitFor((m) => m.type === 'offerSent' && m.offer.id === fileId, 'offerSent');
	assert.equal(sent.offer.state, 'pending');
	await a.fresh((m) => m.type === 'accepted' && m.offerId === fileId, 'accepted at sender', () => b.send({ type: 'accept', offerId: fileId }));
	await b.waitFor((m) => m.type === 'accepted' && m.offerId === fileId, 'accepted at receiver');
	const signalFromA = JSON.stringify({ kind: 'description', description: { type: 'offer', sdp: 'v=0-test' } });
	const relayed = await b.fresh((m) => m.type === 'signal' && m.offerId === fileId, 'signal to B', () => a.send({ type: 'signal', offerId: fileId, signal: JSON.parse(signalFromA) }));
	assert.equal(relayed.from, a.id);
	assert.equal(relayed.signal.description.sdp, 'v=0-test');
	await a.fresh((m) => m.type === 'signal' && m.offerId === fileId, 'signal to A', () => b.send({ type: 'signal', offerId: fileId, signal: { kind: 'candidate', candidate: { candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host' } } }));
	await a.fresh((m) => m.type === 'completed' && m.offerId === fileId, 'completed at A', () => b.send({ type: 'done', offerId: fileId }));
	await sleep(60);
	console.log('ok - offer, accept, signaling relay, completion');

	// Invalid offers are rejected; no content bytes ever reach the server.
	const selfOfferId = '222222222222222222222222';
	await a.fresh((m) => m.type === 'error' && m.code === 'bad_offer' && m.offerId === selfOfferId, 'self offer rejected', () => a.send({ type: 'offer', offer: makeOffer(selfOfferId, a.id) }));
	const offlineId = '333333333333333333333333';
	const offlineErr = await a.fresh((m) => m.type === 'error' && m.code === 'recipient_offline' && m.offerId === offlineId, 'offline recipient rejected', () => a.send({ type: 'offer', offer: makeOffer(offlineId, 'ffffffffffffffffffffffff') }));
	assert.equal(offlineErr.code, 'recipient_offline');
	console.log('ok - authorization and offline-recipient checks');

	// Decline.
	const fileId2 = '444444444444444444444444';
	await b.fresh((m) => m.type === 'offer' && m.offer.id === fileId2, 'second offer at B', () => a.send({ type: 'offer', offer: makeOffer(fileId2, b.id, 'text', 12, '文本标题') }));
	await a.waitFor((m) => m.type === 'offerSent' && m.offer.id === fileId2, 'second offerSent');
	await a.fresh((m) => m.type === 'declined' && m.offerId === fileId2, 'declined at sender', () => b.send({ type: 'decline', offerId: fileId2 }));
	const declineAtB = await b.waitFor((m) => m.type === 'declined' && m.offerId === fileId2, 'declined at receiver');
	assert.equal(declineAtB.offerId, fileId2);
	console.log('ok - decline');

	// Cancel while pending.
	const fileId3 = '555555555555555555555555';
	const cOffer = await c.fresh((m) => m.type === 'offer' && m.offer.id === fileId3, 'offer at C', () => a.send({ type: 'offer', offer: makeOffer(fileId3, c.id) }));
	assert.equal(cOffer.offer.id, fileId3);
	await a.waitFor((m) => m.type === 'offerSent' && m.offer.id === fileId3, 'third offerSent');
	const cancelAtC = await c.fresh((m) => m.type === 'cancelled' && m.offerId === fileId3, 'cancel at C', () => a.send({ type: 'cancel', offerId: fileId3, reason: 'user' }));
	assert.equal(cancelAtC.reason, 'user');
	assert.equal(cancelAtC.by, a.id);
	await a.waitFor((m) => m.type === 'cancelled' && m.offerId === fileId3, 'cancel echo at A');
	console.log('ok - cancel');

	// A second tab with the same device id replaces the first one.
	const fileId4 = '666666666666666666666666';
	await c.fresh((m) => m.type === 'offer' && m.offer.id === fileId4, 'fourth offer at C', () => a.send({ type: 'offer', offer: makeOffer(fileId4, c.id) }));
	await a.waitFor((m) => m.type === 'offerSent' && m.offer.id === fileId4, 'fourth offerSent');
	const bOldCode = b.closed;
	assert.equal(bOldCode, null);
	// A second tab with a different session replaces B and cancels B's offers.
	const b2 = new Peer('乙手机', 'b2');
	b2.id = b.id;
	b2.session = 'deadbeefdeadbeefdeadbeef';
	b2.name = '乙手机新页';
	peers.push(b2);
	await b2.connect();
	await sleep(100);
	assert.equal(b.closed && b.closed.code, 4001, 'old tab should be closed with code 4001');
	const newTabWelcome = await b2.waitFor((m) => m.type === 'welcome', 'welcome new tab');
	assert.equal((newTabWelcome.offers || []).length, 0, 'new tab starts without the old tab offers');
	console.log('ok - duplicate tab replacement uses close code 4001');

	// Close C and wait for grace cleanup and presence removal.
	const fileId5 = '777777777777777777777777';
	await b2.fresh((m) => m.type === 'offer' && m.offer.id === fileId5, 'offer at new B', () => a.send({ type: 'offer', offer: makeOffer(fileId5, b2.id) }));
	await a.waitFor((m) => m.type === 'offerSent' && m.offer.id === fileId5, 'fifth offerSent');
	c.close();
	await sleep(1200);
	const presenceAfterC = await a.waitFor((m) => m.type === 'presence' && m.devices.length === 2, 'presence after C leaves', 9000);
	assert.equal(presenceAfterC.devices.some((d) => d.id === c.id), false);
	console.log('ok - offline cleanup after grace');

	// Closing the target cancels pending offers and notifies the sender.
	const fileId6 = '888888888888888888888888';
	await b2.fresh((m) => m.type === 'offer' && m.offer.id === fileId6, 'offer at new B 2', () => a.send({ type: 'offer', offer: makeOffer(fileId6, b2.id) }));
	await a.waitFor((m) => m.type === 'offerSent' && m.offer.id === fileId6, 'sixth offerSent');
	b2.close();
	const cancelled = await a.fresh((m) => m.type === 'cancelled' && m.offerId === fileId6, 'cancelled by peer offline', async () => {}, 9000);
	assert.equal(cancelled.reason, 'peer_offline');
	console.log('ok - target disconnect cancels pending offer');

	console.log('ALL SIGNALING TESTS PASSED');
} finally {
	for (const peer of peers) {
		try {
			peer.close();
		} catch (err) {
			/* ignore */
		}
	}
}
