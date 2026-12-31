// Regression test for mobile Chrome file acceptance.
//
// Chrome on Android exposes showSaveFilePicker, but mobile picker calls may
// reject immediately (AbortError) without any visible UI. The app must skip
// the picker on mobile, accept immediately, receive in memory, then download.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CDP, evaluate, waitFor, newPage, setFileInput, screenshot, sleep } from './cdp-client.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACTS = path.join(ROOT, 'tools', 'test-artifacts-mobile');
const DOWNLOADS = path.join(ARTIFACTS, 'downloads');
const APP_URL = process.env.LANSHARE_APP_URL || 'https://127.0.0.1:18443/';
const CDP_HTTP = process.env.LANSHARE_CDP || 'http://127.0.0.1:9223';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';

fs.rmSync(ARTIFACTS, { recursive: true, force: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });

const pickerScript = `
	window.__pickerCalls = 0;
	window.__pickerAborts = 0;
	try {
		Object.defineProperty(window, 'showSaveFilePicker', {
			configurable: true,
			writable: true,
			value: function () {
				window.__pickerCalls++;
				return Promise.reject(new DOMException('Blocked on mobile', 'AbortError'));
			}
		});
	} catch (e) {}
`;

const noPickerScript = `
	try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true, writable: true }); } catch (e) {}
`;

function sha256(buffer) {
	return crypto.createHash('sha256').update(buffer).digest('hex');
}

function downloadedFiles(dir) {
	return fs.readdirSync(dir)
		.filter((name) => !name.endsWith('.crdownload') && !name.endsWith('.tmp'))
		.map((name) => ({ name, full: path.join(dir, name) }))
		.filter((file) => fs.statSync(file.full).isFile());
}

async function waitForDownload(dir, expectedSha, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		for (const file of downloadedFiles(dir)) {
			if (sha256(fs.readFileSync(file.full)) === expectedSha) {
				return file;
			}
		}
		await sleep(100);
	}
	return null;
}

const fileName = '手机会话-测试文件.bin';
const filePath = path.join(ARTIFACTS, fileName);
const fileBytes = crypto.randomBytes(700000 + 37);
fs.writeFileSync(filePath, fileBytes);
const expectedSha = sha256(fileBytes);

const version = await (await fetch(CDP_HTTP + '/json/version')).json();
const cdp = await CDP.connect(version.webSocketDebuggerUrl);
let sender = null;
let phone = null;
let passed = false;

try {
	sender = await newPage(cdp, { label: 'sender', url: APP_URL, preScript: noPickerScript });
	phone = await newPage(cdp, {
		label: 'android-phone',
		url: APP_URL,
		width: 390,
		height: 844,
		mobile: true,
		touch: true,
		userAgent: ANDROID_UA,
		platform: 'Linux armv8l',
		preScript: pickerScript,
		downloadPath: DOWNLOADS
	});

	await waitFor(sender, `document.getElementById('netText').textContent.includes('信令在线')`, 'sender online');
	await waitFor(phone, `document.getElementById('netText').textContent.includes('信令在线')`, 'phone online');
	await waitFor(sender, `document.querySelectorAll('#deviceList button.device-card').length >= 1`, 'sender sees phone');
	await waitFor(phone, `document.querySelectorAll('#deviceList button.device-card').length >= 1`, 'phone sees sender');

	const env = await evaluate(phone, `({
		ua: navigator.userAgent,
		mobile: /Android/.test(navigator.userAgent),
		secure: window.isSecureContext,
		pickerApi: typeof window.showSaveFilePicker,
		saveNote: document.getElementById('fileSaveNote').textContent,
		rtc: typeof RTCPeerConnection
	})`);
	assert.equal(env.mobile, true, 'phone should use an Android user agent');
	assert.equal(env.secure, true, 'phone page should be a secure context');
	assert.equal(env.pickerApi, 'function', 'the test deliberately exposes a broken mobile picker API');
	assert.equal(env.rtc, 'function', 'WebRTC should be available');
	assert.ok(env.saveNote.includes('不能直接写入磁盘'), 'mobile UI should describe the download fallback');

	const ids = await evaluate(sender, `({ other: document.querySelector('#deviceList button.device-card').dataset.deviceId })`);
	await evaluate(sender, `document.querySelector('button.device-card[data-device-id="${ids.other}"]').click()`);
	await waitFor(sender, `document.getElementById('composeTitle').textContent.startsWith('发送给 ')`, 'sender selected phone');
	await evaluate(sender, `document.getElementById('tabFile').click()`);
	await setFileInput(sender, filePath);
	await sleep(120);
	if (!(await evaluate(sender, `document.getElementById('fileName').textContent === ${JSON.stringify(fileName)}`))) {
		await evaluate(sender, `document.getElementById('fileInput').dispatchEvent(new Event('change', { bubbles: true }))`);
	}
	await waitFor(sender, `document.getElementById('fileName').textContent === ${JSON.stringify(fileName)} && !document.getElementById('sendBtn').disabled`, 'file selected');
	await evaluate(sender, `document.getElementById('sendBtn').click()`);
	await waitFor(phone, `Array.from(document.querySelectorAll('#pendingList .offer-name')).some((el) => el.textContent === ${JSON.stringify(fileName)})`, 'phone pending file');
	assert.equal(await evaluate(phone, `!!document.querySelector('#pendingList [data-action="accept-direct"]')`), false, 'mobile pending card must not show the desktop-only direct download option');
	await screenshot(phone, path.join(ARTIFACTS, 'mobile-pending.png'), true);

	const point = await evaluate(phone, `(() => {
		const btn = document.querySelector('#pendingList [data-action="accept"]');
		btn.scrollIntoView({ block: 'center' });
		const r = btn.getBoundingClientRect();
		const x = Math.round(r.left + r.width / 2);
		const y = Math.round(r.top + r.height / 2);
		const top = document.elementFromPoint(x, y);
		return { x, y, disabled: btn.disabled, text: btn.textContent.trim(), topAction: top && top.closest('button') ? top.closest('button').dataset.action : null, scrollY };
	})()`);
	assert.equal(point.disabled, false, 'accept button should be enabled');
	assert.equal(point.topAction, 'accept', 'accept button must be the topmost element at its center');

	// Real touch tap, not element.click().
	await phone.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y, radiusX: 4, radiusY: 4, force: 1 }] }, phone.sessionId);
	await sleep(60);
	await phone.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, phone.sessionId);

	await waitFor(phone, `Array.from(document.querySelectorAll('#receivedList .offer-card')).some((c) => c.querySelector('.offer-name').textContent === ${JSON.stringify(fileName)} && c.querySelector('.pill').textContent.includes('已完成'))`, 'phone received file', 30000);
	await waitFor(sender, `Array.from(document.querySelectorAll('#outgoingList .offer-card')).some((c) => c.querySelector('.offer-name').textContent === ${JSON.stringify(fileName)} && c.querySelector('.pill').textContent.includes('已送达'))`, 'sender sees file delivered', 30000);
	assert.equal(await evaluate(phone, `window.__pickerCalls`), 0, 'mobile accept must never call showSaveFilePicker');
	assert.equal(await evaluate(phone, `document.querySelectorAll('#pendingList .offer-card').length`), 0, 'pending card should leave the pending list');

	let downloaded = await waitForDownload(DOWNLOADS, expectedSha, 10000);
	if (!downloaded) {
		await evaluate(phone, `(() => {
			const card = Array.from(document.querySelectorAll('#receivedList .offer-card')).find((c) => c.querySelector('.offer-name').textContent === ${JSON.stringify(fileName)});
			const btn = card && card.querySelector('[data-action="save-file"]');
			if (!btn) return false;
			btn.click();
			return true;
		})()`);
		downloaded = await waitForDownload(DOWNLOADS, expectedSha, 10000);
	}
	assert.ok(downloaded, 'downloaded mobile file should match the original SHA-256');
	assert.equal(downloadedFiles(DOWNLOADS).length >= 1, true);
	await screenshot(phone, path.join(ARTIFACTS, 'mobile-after.png'), true);

	const errors = [...sender.logs, ...phone.logs].filter((line) => line.startsWith('[exception]') || /Refused to|Content Security Policy/i.test(line));
	assert.equal(errors.length, 0, 'browser errors: ' + errors.join('\n'));
	passed = true;
	console.log(`MOBILE FILE TEST PASSED - real touch tap accepted ${fileBytes.length} bytes without calling showSaveFilePicker; SHA-256 matched`);
} catch (err) {
	if (sender) console.error('--- sender logs ---\n' + sender.logs.join('\n'));
	if (phone) console.error('--- phone logs ---\n' + phone.logs.join('\n'));
	throw err;
} finally {
	if (!passed && phone) {
		await screenshot(phone, path.join(ARTIFACTS, 'mobile-failure.png'), true).catch(() => {});
	}
	cdp.close();
}
