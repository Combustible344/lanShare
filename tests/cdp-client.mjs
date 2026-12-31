// Minimal Chrome DevTools Protocol client built only on Node's WebSocket/fetch.
// No third-party packages are required.

export function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CDP {
	constructor(url) {
		this.url = url;
		this.nextId = 1;
		this.pending = new Map();
		this.handlers = new Set();
	}

	static async connect(url) {
		const client = new CDP(url);
		await new Promise((resolve, reject) => {
			const ws = new WebSocket(url);
			client.ws = ws;
			ws.onopen = () => resolve();
			ws.onerror = () => reject(new Error('could not connect to CDP at ' + url));
			ws.onmessage = (event) => client._onMessage(event);
			ws.onclose = () => {
				for (const entry of client.pending.values()) {
					clearTimeout(entry.timer);
					entry.reject(new Error('CDP connection closed: ' + entry.method));
				}
				client.pending.clear();
			};
		});
		return client;
	}

	_onMessage(event) {
		let msg;
		try {
			msg = JSON.parse(event.data);
		} catch (err) {
			return;
		}
		if (msg.id) {
			const entry = this.pending.get(msg.id);
			if (!entry) {
				return;
			}
			this.pending.delete(msg.id);
			clearTimeout(entry.timer);
			if (msg.error) {
				entry.reject(new Error(`${entry.method}: ${msg.error.message} (${msg.error.code})`));
			} else {
				entry.resolve(msg.result || {});
			}
			return;
		}
		if (msg.method) {
			for (const handler of this.handlers) {
				try {
					handler(msg);
				} catch (err) {
					/* a logging handler must never break the protocol client */
				}
			}
		}
	}

	onEvent(handler) {
		this.handlers.add(handler);
		return () => this.handlers.delete(handler);
	}

	send(method, params = {}, sessionId) {
		const id = this.nextId++;
		const payload = { id, method, params };
		if (sessionId) {
			payload.sessionId = sessionId;
		}
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`CDP timeout: ${method}`));
			}, 30000);
			this.pending.set(id, { resolve, reject, timer, method });
			try {
				this.ws.send(JSON.stringify(payload));
			} catch (err) {
				clearTimeout(timer);
				this.pending.delete(id);
				reject(err);
			}
		});
	}

	close() {
		try {
			this.ws.close();
		} catch (err) {
			/* ignore */
		}
	}
}

export async function evaluate(page, expression, options = {}) {
	const result = await page.cdp.send(
		'Runtime.evaluate',
		{
			expression,
			returnByValue: true,
			awaitPromise: options.awaitPromise !== false,
			userGesture: options.userGesture !== false,
			replMode: false
		},
		page.sessionId
	);
	if (result.exceptionDetails) {
		const desc = result.exceptionDetails.exception && result.exceptionDetails.exception.description;
		throw new Error('page evaluation failed: ' + (desc || result.exceptionDetails.text));
	}
	return result.result ? result.result.value : undefined;
}

export async function waitFor(page, expression, label, timeout = 15000) {
	const deadline = Date.now() + timeout;
	let lastError = null;
	while (Date.now() < deadline) {
		try {
			const value = await evaluate(page, expression);
			if (value) {
				return value;
			}
		} catch (err) {
			lastError = err;
		}
		await sleep(80);
	}
	let body = '';
	try {
		body = await evaluate(page, 'document.body ? document.body.innerText : ""');
	} catch (err) {
		/* ignore */
	}
	const logs = (page.logs || []).slice(-16).join('\n');
	throw new Error(
		`Timed out waiting for ${label} on ${page.label}\n` +
			`last error: ${lastError ? lastError.message : 'none'}\n` +
			`--- page text ---\n${String(body).slice(0, 3500)}\n` +
			`--- browser console ---\n${logs}`
	);
}

export async function newPage(cdp, options) {
	const opts = Object.assign({
		width: 1440,
		height: 1000,
		label: 'page',
		url: 'about:blank',
		mobile: false,
		touch: false,
		userAgent: null,
		platform: null
	}, options);
	const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: false });
	const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
	const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
	const page = { cdp, sessionId, browserContextId, targetId, label: opts.label, logs: [] };
	cdp.onEvent((msg) => {
		if (msg.sessionId !== sessionId) {
			return;
		}
		if (msg.method === 'Runtime.consoleAPICalled') {
			const text = (msg.params.args || []).map((arg) => arg.value !== undefined ? String(arg.value) : arg.description || arg.type).join(' ');
			page.logs.push(`[console.${msg.params.type}] ${text}`);
		} else if (msg.method === 'Runtime.exceptionThrown') {
			const details = msg.params.exceptionDetails || {};
			page.logs.push(`[exception] ${details.text} ${details.exception && details.exception.description ? details.exception.description : ''}`);
		} else if (msg.method === 'Log.entryAdded') {
			const entry = msg.params.entry || {};
			page.logs.push(`[log.${entry.level}] ${entry.text}`);
		}
	});
	await cdp.send('Page.enable', {}, sessionId);
	await cdp.send('Runtime.enable', {}, sessionId);
	await cdp.send('Log.enable', {}, sessionId);
	await cdp.send('DOM.enable', {}, sessionId);
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: opts.width, height: opts.height, deviceScaleFactor: 1, mobile: !!opts.mobile }, sessionId);
	if (opts.touch) {
		await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }, sessionId);
	}
	if (opts.userAgent) {
		await cdp.send('Emulation.setUserAgentOverride', { userAgent: opts.userAgent, platform: opts.platform || '' }, sessionId);
	}
	if (opts.preScript) {
		await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: opts.preScript }, sessionId);
	}
	if (opts.downloadPath) {
		await cdp.send('Browser.setDownloadBehavior', {
			behavior: 'allow',
			downloadPath: opts.downloadPath,
			eventsEnabled: true,
			browserContextId
		});
	}
	if (opts.url) {
		await cdp.send('Page.navigate', { url: opts.url }, sessionId);
		await waitFor(page, 'document.readyState === "complete"', 'document ready', 15000);
	}
	return page;
}

export async function setFileInput(page, absolutePath) {
	await page.cdp.send('DOM.enable', {}, page.sessionId);
	const doc = await page.cdp.send('DOM.getDocument', { depth: 0 }, page.sessionId);
	const found = await page.cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fileInput' }, page.sessionId);
	if (!found.nodeId) {
		throw new Error('file input not found');
	}
	await page.cdp.send('DOM.setFileInputFiles', { files: [absolutePath], nodeId: found.nodeId }, page.sessionId);
}

export async function screenshot(page, filePath, fullPage = false) {
	const fs = await import('node:fs');
	const params = { format: 'png', fromSurface: true, captureBeyondViewport: !!fullPage };
	if (fullPage) {
		const metrics = await page.cdp.send('Page.getLayoutMetrics', {}, page.sessionId);
		const size = metrics.cssContentSize || metrics.contentSize;
		params.clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 };
	}
	const shot = await page.cdp.send('Page.captureScreenshot', params, page.sessionId);
	fs.writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
}
