// Real-browser end-to-end test:
//   * two isolated Chrome browser contexts = two LAN devices
//   * real WebRTC DataChannel transfers (memory fallback + File System Access stub)
//   * presence, rename, text, file, accept/decline/cancel, download integrity
//
// Prerequisites: Chrome/CDP on 127.0.0.1:9223 and the LanShare HTTPS server on
// https://127.0.0.1:18443/ (see tests/run-browser-tests.ps1 for a one-command run).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CDP, evaluate, waitFor, newPage, setFileInput, screenshot, sleep } from './cdp-client.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACTS = path.join(ROOT, 'tools', 'test-artifacts');
const DOWNLOADS = path.join(ARTIFACTS, 'downloads');
const APP_URL = process.env.LANSHARE_APP_URL || 'https://127.0.0.1:18443/';
const CDP_HTTP = process.env.LANSHARE_CDP || 'http://127.0.0.1:9223';

fs.rmSync(ARTIFACTS, { recursive: true, force: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });

function sha256(buffer) {
	return crypto.createHash('sha256').update(buffer).digest('hex');
}

function fileSha256(filePath) {
	return sha256(fs.readFileSync(filePath));
}

async function click(page, selector) {
	const ok = await evaluate(page, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
	assert.equal(ok, true, `${page.label}: could not click ${selector}`);
}

async function clickByText(page, scopeSelector, text, actionSelector) {
	const ok = await evaluate(
		page,
		`(() => {
			const cards = Array.from(document.querySelectorAll(${JSON.stringify(scopeSelector + ' .offer-card')}));
			const card = cards.find((c) => { const n = c.querySelector('.offer-name'); return n && n.textContent === ${JSON.stringify(text)}; });
			if (!card) return false;
			const btn = ${actionSelector ? `card.querySelector(${JSON.stringify(actionSelector)})` : 'card'};
			if (!btn) return false;
			btn.click();
			return true;
		})()`
	);
	assert.equal(ok, true, `${page.label}: could not find card/action for ${text}`);
}

async function setInput(page, id, value) {
	await evaluate(
		page,
		`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`
	);
}

async function renameDevice(page, name) {
	await click(page, '#meButton');
	await waitFor(page, '!document.getElementById("nameModal").hidden', 'name modal open');
	await setInput(page, 'nameInput', name);
	await click(page, '#nameSave');
	await waitFor(page, `document.getElementById('meName').textContent === ${JSON.stringify(name)}`, 'renamed device');
}

async function setColorScheme(page, scheme) {
	await page.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, page.sessionId);
}

function hasDeviceExpression(name) {
	return `Array.from(document.querySelectorAll('#deviceList button.device-card')).some((c) => c.querySelector('.device-copy strong').textContent === ${JSON.stringify(name)})`;
}

function pendingHas(name) {
	return `Array.from(document.querySelectorAll('#pendingList .offer-name')).some((el) => el.textContent === ${JSON.stringify(name)})`;
}

function outgoingHas(name, pillText) {
	return `Array.from(document.querySelectorAll('#outgoingList .offer-card')).some((c) => c.querySelector('.offer-name').textContent === ${JSON.stringify(name)} && c.querySelector('.pill').textContent.includes(${JSON.stringify(pillText)}))`;
}

function receivedHas(name, pillText) {
	return `Array.from(document.querySelectorAll('#receivedList .offer-card')).some((c) => c.querySelector('.offer-name').textContent === ${JSON.stringify(name)} && c.querySelector('.pill').textContent.includes(${JSON.stringify(pillText)}))`;
}

function findDownloadedFile(dir, excludeNames = []) {
	const names = fs.readdirSync(dir).filter((n) => !excludeNames.includes(n) && !n.endsWith('.crdownload') && !n.endsWith('.tmp'));
	return names.map((n) => ({ name: n, full: path.join(dir, n), stat: fs.statSync(path.join(dir, n)) })).filter((f) => f.stat.isFile());
}

async function waitForDownload(dir, expectedSha, timeoutMs, action) {
	const deadline = Date.now() + timeoutMs;
	let clicked = false;
	while (Date.now() < deadline) {
		const files = findDownloadedFile(dir);
		for (const file of files) {
			if (sha256(fs.readFileSync(file.full)) === expectedSha) {
				return file;
			}
		}
		if (!clicked && action && Date.now() > deadline - timeoutMs + 2500) {
			clicked = true;
			await action().catch(() => {});
		}
		await sleep(100);
	}
	return null;
}

const textMessage = '会议室：3 楼东侧\nWi‑Fi：Guest-5G\n密码：lan-share-2026!@#\n今晚 8 点见 🎉';
const file8Name = 'p2p-测试文件-8mb.bin';
const file8Path = path.join(ARTIFACTS, file8Name);
const file8 = crypto.randomBytes(8 * 1024 * 1024 + 321);
fs.writeFileSync(file8Path, file8);
const fsFileName = 'fs-stub-1.3mb.bin';
const fsFilePath = path.join(ARTIFACTS, fsFileName);
const fsFile = crypto.randomBytes(1300000 + 17);
fs.writeFileSync(fsFilePath, fsFile);

const noPickerScript = `
	try { Object.defineProperty(Window.prototype, 'showSaveFilePicker', { value: undefined, configurable: true, writable: true }); } catch (e) {}
	try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true, writable: true }); } catch (e) {}
`;

const version = await (await fetch(CDP_HTTP + '/json/version')).json();
const cdp = await CDP.connect(version.webSocketDebuggerUrl);
let pageA = null;
let pageB = null;
let passed = false;

try {
	pageA = await newPage(cdp, { label: 'device-A', url: APP_URL, width: 1440, height: 1000, preScript: noPickerScript });
	pageB = await newPage(cdp, { label: 'device-B', url: APP_URL, width: 1440, height: 1000, preScript: noPickerScript, downloadPath: DOWNLOADS });

	await waitFor(pageA, `document.getElementById('netText').textContent.includes('信令在线')`, 'A signaling online');
	await waitFor(pageB, `document.getElementById('netText').textContent.includes('信令在线')`, 'B signaling online');
	await waitFor(pageA, `document.getElementById('compatBanner').hidden === true`, 'A WebRTC compatible');
	await waitFor(pageB, `document.getElementById('compatBanner').hidden === true`, 'B WebRTC compatible');

	const envA = await evaluate(pageA, '({ secure: window.isSecureContext, rtc: typeof RTCPeerConnection, picker: typeof window.showSaveFilePicker })');
	assert.equal(envA.secure, true, 'page A should be a secure context');
	assert.equal(envA.rtc, 'function', 'RTCPeerConnection should exist');
	assert.equal(envA.picker, 'undefined', 'memory-fallback test should hide showSaveFilePicker');
	console.log('ok - both pages are online, secure, WebRTC-capable, and use the memory fallback');

	await waitFor(pageA, `document.querySelectorAll('#deviceList button.device-card').length >= 1`, 'A sees B online');
	await waitFor(pageB, `document.querySelectorAll('#deviceList button.device-card').length >= 1`, 'B sees A online');
	await waitFor(pageA, `document.getElementById('onlineCount').textContent.trim() === '2 台在线'`, 'A online count');
	await waitFor(pageB, `document.getElementById('onlineCount').textContent.trim() === '2 台在线'`, 'B online count');

	await renameDevice(pageA, '书房电脑');
	await renameDevice(pageB, '口袋手机');
	await waitFor(pageA, hasDeviceExpression('口袋手机'), 'A sees renamed B');
	await waitFor(pageB, hasDeviceExpression('书房电脑'), 'B sees renamed A');
	console.log('ok - realtime presence and device renaming');

	const idA = await evaluate(pageA, `localStorage.getItem('lanshare.p2p.device.id.v2')`);
	const idB = await evaluate(pageB, `localStorage.getItem('lanshare.p2p.device.id.v2')`);
	assert.ok(/^[0-9a-f]{24}$/.test(idA) && /^[0-9a-f]{24}$/.test(idB) && idA !== idB, 'device ids should be distinct 24-char hex');

	await click(pageA, `button.device-card[data-device-id="${idB}"]`);
	await waitFor(pageA, `document.getElementById('composeTitle').textContent === '发送给 口袋手机'`, 'A selected B');
	console.log('ok - sender selects a recipient');

	/* ---------------- text offer + accept + P2P text transfer ---------------- */
	await click(pageA, '#tabText');
	await waitFor(pageA, `document.getElementById('textPane').hidden === false`, 'text tab visible');
	const textTitle = '会议地址与 Wi‑Fi';
	await setInput(pageA, 'textTitle', textTitle);
	await setInput(pageA, 'textBody', textMessage);
	await waitFor(pageA, `!document.getElementById('sendBtn').disabled`, 'text send enabled');
	await click(pageA, '#sendBtn');

	await waitFor(pageA, outgoingHas(textTitle, '等待确认'), 'A outgoing text pending');
	await waitFor(pageB, pendingHas(textTitle), 'B incoming text pending');
	await waitFor(pageB, `document.title.includes('待确认') && !document.getElementById('pendingBadge').hidden`, 'B pending title and badge');
	assert.equal(await evaluate(pageB, `document.getElementById('textPane').hidden`), true, 'B should not display pending text content before accepting');
	assert.equal(await evaluate(pageB, `document.querySelectorAll('#receivedList .offer-card').length`), 0, 'B has no received cards before accepting');
	await screenshot(pageB, path.join(ARTIFACTS, '01-b-pending.png'), true);

	await clickByText(pageB, '#pendingList', textTitle, '[data-action="accept"]');
	await waitFor(
		pageB,
		`(() => { const pre = document.querySelector('#receivedList pre.text-content'); return !!pre && pre.textContent === ${JSON.stringify(textMessage)}; })()`,
		'B received exact text'
	);
	await waitFor(pageB, receivedHas(textTitle, '已完成'), 'B text card completed');
	await waitFor(pageA, outgoingHas(textTitle, '已送达'), 'A text delivered');
	await waitFor(pageB, `document.querySelectorAll('#pendingList .offer-card').length === 0 && !document.title.includes('待确认')`, 'B pending cleared');
	assert.equal(await evaluate(pageA, `document.getElementById('textBody').value`), '', 'A composer cleared after offer was accepted by server');
	assert.equal(await evaluate(pageA, `document.getElementById('sendBtn').disabled`), true, 'A send disabled after clearing');
	console.log('ok - text: offer -> receiver confirm -> WebRTC DataChannel -> exact text displayed');

	/* ---------------- file offer + accept + P2P file transfer ---------------- */
	await click(pageA, '#tabFile');
	await waitFor(pageA, `document.getElementById('filePane').hidden === false`, 'file tab visible');
	await setFileInput(pageA, file8Path);
	await sleep(120);
	if (!(await evaluate(pageA, `document.getElementById('fileChip').hidden === false`))) {
		await evaluate(pageA, `document.getElementById('fileInput').dispatchEvent(new Event('change', { bubbles: true }))`);
	}
	await waitFor(pageA, `document.getElementById('fileChip').hidden === false && document.getElementById('fileName').textContent === ${JSON.stringify(file8Name)}`, 'file selected in A');
	await waitFor(pageA, `!document.getElementById('sendBtn').disabled`, 'file send enabled');
	await click(pageA, '#sendBtn');
	await waitFor(pageA, outgoingHas(file8Name, '等待确认'), 'A outgoing file pending');
	await waitFor(pageB, pendingHas(file8Name), 'B incoming file pending');
	await waitFor(pageB, `!document.getElementById('pendingList').hidden`, 'B pending group visible');
	await clickByText(pageB, '#pendingList', file8Name, '[data-action="accept"]');
	await waitFor(pageB, receivedHas(file8Name, '已完成'), 'B file card completed', 30000);
	await waitFor(pageA, outgoingHas(file8Name, '已送达'), 'A file delivered', 30000);
	const saveBtnExists = await evaluate(
		pageB,
		`(() => { const c = Array.from(document.querySelectorAll('#receivedList .offer-card')).find((c) => c.querySelector('.offer-name').textContent === ${JSON.stringify(file8Name)}); return !!(c && c.querySelector('[data-action="save-file"]')); })()`
	);
	assert.equal(saveBtnExists, true, 'memory-mode received file should offer a save button');

	let downloaded = await waitForDownload(DOWNLOADS, sha256(file8), 12000);
	if (!downloaded) {
		await clickByText(pageB, '#receivedList', file8Name, '[data-action="save-file"]');
		downloaded = await waitForDownload(DOWNLOADS, sha256(file8), 12000);
	}
	assert.ok(downloaded, 'downloaded file with matching SHA-256 should exist');
	assert.equal(downloaded.stat.size, file8.length, 'downloaded file size');
	console.log(`ok - file: WebRTC transfer of ${file8.length} bytes, SHA-256 matches downloaded file (${downloaded.name})`);

	await waitFor(pageA, `!document.getElementById('toast').classList.contains('is-visible')`, 'A toast hidden before screenshots', 8000).catch(() => {});
	await waitFor(pageB, `!document.getElementById('toast').classList.contains('is-visible')`, 'B toast hidden before screenshots', 8000).catch(() => {});
	await screenshot(pageA, path.join(ARTIFACTS, '02-a-desktop-dark.png'), true);
	await screenshot(pageB, path.join(ARTIFACTS, '03-b-desktop-dark.png'), true);
	await setColorScheme(pageA, 'light');
	await setColorScheme(pageB, 'light');
	await sleep(300);
	await screenshot(pageA, path.join(ARTIFACTS, '02-a-desktop-light.png'), true);
	await screenshot(pageB, path.join(ARTIFACTS, '03-b-desktop-light.png'), true);
	await pageB.cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, pageB.sessionId);
	await sleep(350);
	await screenshot(pageB, path.join(ARTIFACTS, '04-b-mobile-light.png'), true);
	await pageB.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, pageB.sessionId);
	await sleep(200);

	/* ---------------- File System Access (streaming) branch with stub ---------------- */
	await evaluate(
		pageB,
		`(() => {
			window.__fsChunks = [];
			window.__fsPickerCalls = 0;
			window.__fsClosed = false;
			window.__fsAborted = false;
			window.showSaveFilePicker = async function (opts) {
				window.__fsPickerCalls++;
				window.__fsSuggestedName = opts && opts.suggestedName;
				return {
					name: 'stubbed-save.bin',
					async createWritable() {
						return {
							async write(chunk) { window.__fsChunks.push(chunk); },
							async close() { window.__fsClosed = true; },
							async abort() { window.__fsAborted = true; }
						};
					}
				};
			};
			return true;
		})()`
	);
	await click(pageA, '#tabFile');
	await setFileInput(pageA, fsFilePath);
	await sleep(100);
	if (!(await evaluate(pageA, `document.getElementById('fileName').textContent === ${JSON.stringify(fsFileName)}`))) {
		await evaluate(pageA, `document.getElementById('fileInput').dispatchEvent(new Event('change', { bubbles: true }))`);
	}
	await waitFor(pageA, `document.getElementById('fileName').textContent === ${JSON.stringify(fsFileName)} && !document.getElementById('sendBtn').disabled`, 'FS test file selected');
	await click(pageA, '#sendBtn');
	await waitFor(pageA, outgoingHas(fsFileName, '等待确认'), 'FS outgoing pending');
	await waitFor(pageB, pendingHas(fsFileName), 'FS incoming pending');
	await clickByText(pageB, '#pendingList', fsFileName, '[data-action="accept"]');
	await waitFor(pageB, receivedHas(fsFileName, '已完成'), 'FS file card completed', 30000);
	await waitFor(
		pageB,
		`(() => { const c = Array.from(document.querySelectorAll('#receivedList .offer-card')).find((c) => c.querySelector('.offer-name').textContent === ${JSON.stringify(fsFileName)}); return !!(c && c.textContent.includes('已保存到本地：stubbed-save.bin')); })()`,
		'FS saved-to-disk note'
	);
	await waitFor(pageA, outgoingHas(fsFileName, '已送达'), 'FS outgoing delivered', 30000);
	await sleep(250);
	const fsResult = await evaluate(
		pageB,
		`(async () => {
			const chunks = window.__fsChunks;
			const total = chunks.reduce((n, c) => n + c.byteLength, 0);
			const all = new Uint8Array(total);
			let offset = 0;
			for (const c of chunks) { all.set(c, offset); offset += c.byteLength; }
			const digest = await crypto.subtle.digest('SHA-256', all);
			return {
				total,
				hex: Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join(''),
				closed: window.__fsClosed,
				aborted: window.__fsAborted,
				pickerCalls: window.__fsPickerCalls,
				suggested: window.__fsSuggestedName
			};
		})()`
	);
	assert.equal(fsResult.total, fsFile.length, 'FS stub byte count');
	assert.equal(fsResult.hex, sha256(fsFile), 'FS stub SHA-256');
	assert.equal(fsResult.closed, true, 'FS writable closed');
	assert.equal(fsResult.aborted, false, 'FS writable not aborted');
	assert.equal(fsResult.pickerCalls, 1, 'picker called once');
	assert.equal(fsResult.suggested, fsFileName, 'picker suggested original filename');
	console.log('ok - File System Access branch streams chunks to disk and closes cleanly');

	/* ---------------- decline ---------------- */
	const declineText = '这条请求会被拒绝';
	await click(pageA, '#tabText');
	await setInput(pageA, 'textTitle', declineText);
	await setInput(pageA, 'textBody', '不会被传输的文本');
	await waitFor(pageA, `!document.getElementById('sendBtn').disabled`, 'decline offer send enabled');
	await click(pageA, '#sendBtn');
	await waitFor(pageA, outgoingHas(declineText, '等待确认'), 'decline outgoing pending');
	await waitFor(pageB, pendingHas(declineText), 'decline incoming pending');
	await clickByText(pageB, '#pendingList', declineText, '[data-action="decline"]');
	await waitFor(pageA, outgoingHas(declineText, '已拒绝'), 'sender sees declined');
	await waitFor(pageB, `!${pendingHas(declineText)}`, 'receiver pending removed after decline');
	console.log('ok - receiver can decline; sender sees 已拒绝');

	/* ---------------- cancel while pending ---------------- */
	const cancelText = '这条请求会被取消';
	await setInput(pageA, 'textTitle', cancelText);
	await setInput(pageA, 'textBody', '取消测试');
	await waitFor(pageA, `!document.getElementById('sendBtn').disabled`, 'cancel offer send enabled');
	await click(pageA, '#sendBtn');
	await waitFor(pageA, outgoingHas(cancelText, '等待确认'), 'cancel outgoing pending');
	await waitFor(pageB, pendingHas(cancelText), 'cancel incoming pending');
	await sleep(200);
	await clickByText(pageA, '#outgoingList', cancelText, '[data-action="cancel"]');
	await waitFor(pageA, outgoingHas(cancelText, '已取消'), 'sender sees cancelled');
	await waitFor(pageB, `!${pendingHas(cancelText)}`, 'receiver pending removed after sender cancel');
	console.log('ok - sender can cancel a pending request in realtime');

	/* ---------------- offline + reconnect presence ---------------- */
	await pageB.cdp.send('Page.navigate', { url: 'about:blank' }, pageB.sessionId);
	await waitFor(pageA, `document.getElementById('onlineCount').textContent.trim() === '1 台在线'`, 'A sees B offline after grace', 8000);
	await pageB.cdp.send('Page.navigate', { url: APP_URL }, pageB.sessionId);
	await waitFor(pageB, `document.getElementById('netText').textContent.includes('信令在线')`, 'B reconnected after reload');
	await waitFor(pageB, `document.getElementById('onlineCount').textContent.trim() === '2 台在线'`, 'B sees 2 devices after reload');
	await waitFor(pageA, hasDeviceExpression('口袋手机'), 'A sees B online again');
	await waitFor(pageA, `document.getElementById('onlineCount').textContent.trim() === '2 台在线'`, 'A online count restored');
	console.log('ok - closing/reopening the page updates presence in realtime');

	const errors = [...pageA.logs, ...pageB.logs].filter((line) => line.startsWith('[exception]') || /Refused to|Content Security Policy/i.test(line));
	if (errors.length) {
		throw new Error('browser reported errors:\n' + errors.join('\n'));
	}
	const consoleErrors = [...pageA.logs, ...pageB.logs].filter((line) => line.startsWith('[console.error]'));
	if (consoleErrors.length) {
		throw new Error('console.error output:\n' + consoleErrors.join('\n'));
	}
	passed = true;
	console.log('ALL BROWSER TESTS PASSED');
} catch (err) {
	if (pageA) {
		console.error('--- page A logs ---\n' + pageA.logs.join('\n'));
	}
	if (pageB) {
		console.error('--- page B logs ---\n' + pageB.logs.join('\n'));
	}
	throw err;
} finally {
	if (!passed && pageA && pageB) {
		await screenshot(pageA, path.join(ARTIFACTS, 'failure-a.png'), true).catch(() => {});
		await screenshot(pageB, path.join(ARTIFACTS, 'failure-b.png'), true).catch(() => {});
	}
	cdp.close();
}
