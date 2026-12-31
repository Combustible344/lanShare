(function () {
	'use strict';

	/* ------------------------------------------------------------------
	 * LanShare P2P front end.
	 * The router only relays tiny signaling messages. File and text bytes
	 * travel over an encrypted WebRTC DataChannel directly between browsers.
	 * ------------------------------------------------------------------ */

	var LIMITS = {
		fileMax: 100 * 1024 * 1024 * 1024,
		textMax: 1024 * 1024,
		fileNameRunes: 255,
		titleRunes: 80,
		deviceNameRunes: 32
	};

	var CHUNK_SIZE = 16 * 1024;
	var ACK_STEP = 256 * 1024;
	var SEND_WINDOW = 4 * 1024 * 1024;
	var MAX_BUFFERED = 2 * 1024 * 1024;
	var LOW_BUFFER = 512 * 1024;
	var CONNECT_TIMEOUT = 30000;
	var IDLE_TIMEOUT = 60000;
	var ICE_DISCONNECT_TIMEOUT = 8000;
	var STORAGE_ID = 'lanshare.p2p.device.id.v2';
	var STORAGE_NAME = 'lanshare.p2p.device.name.v2';
	var TERMINAL = { completed: true, declined: true, cancelled: true, failed: true };

	var ICONS = {
		file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>',
		text: '<path d="M5 6h14M5 11h14M5 16h9M5 21h6"/>',
		check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
		x: '<path d="m6 6 12 12M18 6 6 18"/>',
		download: '<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14"/>',
		copy: '<rect x="8" y="8" width="11" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-6A2.5 2.5 0 0 0 5 6.5v8A2.5 2.5 0 0 0 7.5 17H8"/>',
		save: '<path d="M5 4h11l3 3v13H5V4Z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
		trash: '<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/>',
		alert: '<path d="M12 3 2.8 19h18.4L12 3Z"/><path d="M12 9v5M12 17.2v.2"/>',
		shield: '<path d="M12 3 5 6v5c0 4.6 2.9 8.2 7 10 4.1-1.8 7-5.4 7-10V6l-7-3Z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
		clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'
	};

	var ERROR_TEXT = {
		recipient_offline: '接收设备已离线，请重新选择',
		not_found: '该请求已失效',
		forbidden: '无权执行该操作',
		invalid_state: '请求状态已变化，请重试',
		bad_signal: '直连协商失败，请重试',
		peer_offline: '对方已离线',
		busy: '服务器繁忙，请稍后重试',
		too_large: '文件超过 100 GB 上限',
		bad_offer_name: '文件名或标题过长、无效',
		bad_offer: '请求内容无效',
		bad_hello: '页面标识无效，请刷新后重试',
		bad_name: '设备名称无效',
		server_full: '当前连接数已满，请稍后重试',
		signaling_lost: '信令连接中断'
	};

	var REASON_TEXT = {
		user: '已取消',
		connection_failed: '无法建立直连：两台设备需在同一局域网，并允许浏览器直连',
		connection_timeout: '建立直连超时，请确认两台设备连在同一个 Wi‑Fi 后重试',
		transfer_timeout: '传输超时，连接长时间没有响应',
		transfer_failed: '点对点连接中断，传输未完成',
		save_failed: '保存到本地失败，请检查磁盘空间或保存位置权限',
		protocol_error: '传输数据校验失败',
		source_missing: '源文件或文本已不可用，请重新发送',
		source_changed: '发送前文件发生了变化，请重新选择后发送',
		source_unreadable: '无法读取源文件，请检查文件是否仍然存在及权限',
		webrtc_unavailable: '当前浏览器不支持 WebRTC 点对点传输',
		signaling_lost: '信令连接中断，请求已失效',
		peer_offline: '对方已离线',
		peer_replaced: '对方页面已刷新或重新打开，请重新发送',
		server_timeout: '请求已超时',
		timeout: '连接超时'
	};

	function $(id) {
		return document.getElementById(id);
	}

	var ui = {
		netPill: $('netPill'),
		netText: $('netText'),
		meButton: $('meButton'),
		meName: $('meName'),
		meAvatar: $('meAvatar'),
		onlineCount: $('onlineCount'),
		deviceList: $('deviceList'),
		deviceEmpty: $('deviceEmpty'),
		composeTitle: $('composeTitle'),
		composeHint: $('composeHint'),
		compatBanner: $('compatBanner'),
		compatText: $('compatText'),
		tabFile: $('tabFile'),
		tabText: $('tabText'),
		filePane: $('filePane'),
		textPane: $('textPane'),
		dropzone: $('dropzone'),
		fileInput: $('fileInput'),
		fileChip: $('fileChip'),
		fileName: $('fileName'),
		fileSize: $('fileSize'),
		clearFileBtn: $('clearFileBtn'),
		fileSaveNote: $('fileSaveNote'),
		textTitle: $('textTitle'),
		textBody: $('textBody'),
		textCount: $('textCount'),
		textLimitHint: $('textLimitHint'),
		sendBtn: $('sendBtn'),
		sendBtnLabel: $('sendBtnLabel'),
		pendingBadge: $('pendingBadge'),
		activityEmpty: $('activityEmpty'),
		pendingGroup: $('pendingGroup'),
		pendingList: $('pendingList'),
		receivedGroup: $('receivedGroup'),
		receivedList: $('receivedList'),
		outgoingGroup: $('outgoingGroup'),
		outgoingList: $('outgoingList'),
		toast: $('toast'),
		nameModal: $('nameModal'),
		nameForm: $('nameForm'),
		nameInput: $('nameInput'),
		nameError: $('nameError'),
		nameCancel: $('nameCancel'),
		nameModalClose: $('nameModalClose'),
		nameSave: $('nameSave')
	};

	var supportsWebRTC = typeof window.RTCPeerConnection === 'function';
	var secureForWebRTC = window.isSecureContext === true;
	var webrtcUsable = supportsWebRTC && secureForWebRTC;

	var state = {
		me: {
			id: loadOrCreateId(),
			session: randomHex(12),
			name: loadName()
		},
		ws: null,
		wsReady: false,
		everConnected: false,
		stopped: false,
		reconnectAttempt: 0,
		reconnectTimer: null,
		devices: [],
		offers: new Map(),
		selectedDeviceId: null,
		tab: 'file',
		file: null,
		pendingSend: null,
		nameModalOpen: false,
		toastTimer: null,
		lastIncomingToastId: null
	};

	/* ------------------------------------------------------------------
	 * Small utilities
	 * ------------------------------------------------------------------ */

	function storageGet(key) {
		try {
			return window.localStorage.getItem(key);
		} catch (err) {
			return null;
		}
	}

	function storageSet(key, value) {
		try {
			window.localStorage.setItem(key, value);
		} catch (err) {
			/* Private mode or disabled storage: keep the in-memory identity. */
		}
	}

	function randomHex(byteCount) {
		var bytes = new Uint8Array(byteCount);
		if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
			window.crypto.getRandomValues(bytes);
		} else {
			for (var i = 0; i < bytes.length; i++) {
				bytes[i] = Math.floor(Math.random() * 256);
			}
		}
		var out = '';
		for (var j = 0; j < bytes.length; j++) {
			out += ('0' + bytes[j].toString(16)).slice(-2);
		}
		return out;
	}

	function loadOrCreateId() {
		var id = storageGet(STORAGE_ID);
		if (!id || !/^[0-9a-f]{16,40}$/.test(id)) {
			id = randomHex(12);
			storageSet(STORAGE_ID, id);
		}
		return id;
	}

	function defaultDeviceName() {
		var ua = navigator.userAgent || '';
		var base = '设备';
		if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) {
			base = '手机';
		} else if (/Windows/i.test(ua)) {
			base = '电脑';
		} else if (/Macintosh|Mac OS X/i.test(ua)) {
			base = 'Mac';
		} else if (/Linux/i.test(ua)) {
			base = 'Linux';
		}
		return base + '-' + randomHex(2).toUpperCase();
	}

	function loadName() {
		var name = storageGet(STORAGE_NAME);
		if (!validDeviceName(name)) {
			name = defaultDeviceName();
			storageSet(STORAGE_NAME, name);
		}
		return name.trim();
	}

	function validDeviceName(name) {
		if (typeof name !== 'string') {
			return false;
		}
		var trimmed = name.trim();
		if (!trimmed || Array.from(trimmed).length > LIMITS.deviceNameRunes) {
			return false;
		}
		for (var i = 0; i < trimmed.length; i++) {
			var code = trimmed.charCodeAt(i);
			if (code < 32 || code === 127) {
				return false;
			}
		}
		return true;
	}

	function runeCount(text) {
		return Array.from(text || '').length;
	}

	function byteLength(text) {
		var str = text || '';
		if (typeof window.TextEncoder === 'function') {
			return new TextEncoder().encode(str).byteLength;
		}
		return new Blob([str]).size;
	}

	function formatSize(bytes) {
		var n = Number(bytes) || 0;
		if (n < 1024) {
			return Math.max(0, Math.floor(n)) + ' B';
		}
		var units = ['KB', 'MB', 'GB', 'TB'];
		var value = n / 1024;
		var index = 0;
		while (value >= 1024 && index < units.length - 1) {
			value /= 1024;
			index++;
		}
		return (value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)).replace(/\.0+$/, '') + ' ' + units[index];
	}

	function timeAgo(seconds) {
		var then = Number(seconds) || 0;
		if (!then) {
			return '刚刚';
		}
		var diff = Math.max(0, Math.floor(Date.now() / 1000) - then);
		// Unsynced routers can have a clock far in the past; offers never live
		// longer than a day, so absurd ages should not be shown on cards.
		if (diff > 7 * 86400) {
			return '刚刚';
		}
		if (diff < 10) {
			return '刚刚';
		}
		if (diff < 60) {
			return diff + ' 秒前';
		}
		if (diff < 3600) {
			return Math.floor(diff / 60) + ' 分钟前';
		}
		if (diff < 86400) {
			return Math.floor(diff / 3600) + ' 小时前';
		}
		return Math.floor(diff / 86400) + ' 天前';
	}

	function initialOf(name) {
		var trimmed = (name || '').trim();
		if (!trimmed) {
			return '?';
		}
		var first = Array.from(trimmed)[0];
		return first.toUpperCase();
	}

	function toneFor(seed) {
		var text = String(seed || '');
		var sum = 0;
		for (var i = 0; i < text.length; i++) {
			sum = (sum * 31 + text.charCodeAt(i)) % 1000003;
		}
		return sum % 6;
	}

	function safeFileName(name, fallback) {
		var clean = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim();
		if (!clean) {
			clean = fallback || 'file';
		}
		if (runeCount(clean) > 180) {
			clean = Array.from(clean).slice(0, 180).join('');
		}
		return clean;
	}

	function sanitizeReason(reason) {
		return /^[a-z_]{1,32}$/.test(String(reason || '')) ? reason : 'user';
	}

	function isTerminal(stateName) {
		return !!TERMINAL[stateName];
	}

	function validServerOffer(o) {
		if (!o || typeof o !== 'object') {
			return false;
		}
		if (!/^[0-9a-f]{16,40}$/.test(String(o.id || '')) || !/^[0-9a-f]{16,40}$/.test(String(o.from || '')) || !/^[0-9a-f]{16,40}$/.test(String(o.to || ''))) {
			return false;
		}
		if (o.kind !== 'file' && o.kind !== 'text') {
			return false;
		}
		if (typeof o.name !== 'string' || !o.name) {
			return false;
		}
		if (typeof o.size !== 'number' || !isFinite(o.size) || o.size < 0) {
			return false;
		}
		return true;
	}

	function isMobileBrowser() {
		var ua = navigator.userAgent || '';
		if (/Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony|Silk|Kindle/i.test(ua)) {
			return true;
		}
		if (navigator.userAgentData && navigator.userAgentData.mobile === true) {
			return true;
		}
		// Catch phones/tablets requesting "desktop site", and touch-first hybrids.
		if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints > 0) {
			return true;
		}
		// iPadOS 13+ may report a desktop Macintosh UA while still being a touch device.
		if (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) {
			return true;
		}
		return false;
	}

	function isFileSystemPickerAvailable() {
		// Chrome on Android exposes showSaveFilePicker, but mobile pickers can
		// reject immediately (AbortError) or be hidden behind the browser UI.
		// Mobile devices always use the reliable in-memory + download path.
		return !isMobileBrowser() && typeof window.showSaveFilePicker === 'function' && window.isSecureContext === true;
	}

	/* ------------------------------------------------------------------
	 * DOM helpers (all user-provided strings go through textContent)
	 * ------------------------------------------------------------------ */

	function make(tag, className, text) {
		var el = document.createElement(tag);
		if (className) {
			el.className = className;
		}
		if (text !== undefined && text !== null) {
			el.textContent = String(text);
		}
		return el;
	}

	function iconEl(name) {
		var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('fill', 'none');
		svg.setAttribute('stroke', 'currentColor');
		svg.setAttribute('stroke-width', '1.8');
		svg.setAttribute('stroke-linecap', 'round');
		svg.setAttribute('stroke-linejoin', 'round');
		svg.setAttribute('aria-hidden', 'true');
		svg.setAttribute('class', 'ico');
		svg.innerHTML = ICONS[name] || '';
		return svg;
	}

	function setAvatar(el, name, seed, keepSmall) {
		el.className = 'avatar' + (keepSmall ? ' avatar-sm' : '') + ' av-' + toneFor(seed);
		el.textContent = initialOf(name);
	}

	function formatMeta() {
		var meta = [];
		for (var i = 0; i < arguments.length; i++) {
			if (arguments[i] !== null && arguments[i] !== undefined && arguments[i] !== '') {
				meta.push(String(arguments[i]));
			}
		}
		return meta;
	}

	function appendMeta(parent, parts) {
		for (var i = 0; i < parts.length; i++) {
			parent.appendChild(make('span', '', parts[i]));
		}
	}

	function pill(text, cls, live) {
		var node = make('span', 'pill ' + cls);
		if (live) {
			node.appendChild(make('i', 'pill-dot live'));
		}
		node.appendChild(document.createTextNode(text));
		return node;
	}

	function button(action, offerId, label, icon, cls) {
		var b = make('button', 'btn ' + (cls || 'btn-soft'));
		b.type = 'button';
		b.dataset.action = action;
		b.dataset.id = offerId;
		if (icon) {
			b.appendChild(iconEl(icon));
		}
		b.appendChild(document.createTextNode(label));
		return b;
	}

	function toast(message, type, duration) {
		if (!message) {
			return;
		}
		if (state.toastTimer) {
			clearTimeout(state.toastTimer);
		}
		ui.toast.textContent = message;
		ui.toast.dataset.type = type === 'error' ? 'error' : 'info';
		ui.toast.classList.add('is-visible');
		state.toastTimer = setTimeout(function () {
			ui.toast.classList.remove('is-visible');
			state.toastTimer = null;
		}, duration || 3600);
	}

	function peerName(id, fallback) {
		if (id === state.me.id) {
			return state.me.name;
		}
		for (var i = 0; i < state.devices.length; i++) {
			if (state.devices[i].id === id) {
				return state.devices[i].name;
			}
		}
		return fallback || '对方设备';
	}

	function selectedDevice() {
		if (!state.selectedDeviceId) {
			return null;
		}
		for (var i = 0; i < state.devices.length; i++) {
			if (state.devices[i].id === state.selectedDeviceId && state.devices[i].id !== state.me.id) {
				return state.devices[i];
			}
		}
		return null;
	}

	function compatMessage() {
		if (!supportsWebRTC) {
			return '当前浏览器不支持 WebRTC 点对点直传，请使用新版 Chrome、Edge、Safari 或 Firefox。';
		}
		if (!secureForWebRTC) {
			return '当前页面不是 HTTPS 安全环境，浏览器会阻止 WebRTC 直传。请改用 https:// 地址访问本服务。';
		}
		return '';
	}

	/* ------------------------------------------------------------------
	 * Connection state / status UI
	 * ------------------------------------------------------------------ */

	function setConnection(status) {
		var texts = {
			connecting: '正在连接路由器…',
			online: '信令在线 · 实时直连',
			reconnecting: '信令断开 · 正在重连…',
			replaced: '已在另一个页面打开'
		};
		ui.netPill.dataset.state = status;
		ui.netText.textContent = texts[status] || texts.connecting;
	}

	function updateMeUI() {
		ui.meName.textContent = state.me.name;
		setAvatar(ui.meAvatar, state.me.name, state.me.id, true);
	}

	function scheduleReconnect() {
		if (state.stopped) {
			return;
		}
		if (state.reconnectTimer) {
			clearTimeout(state.reconnectTimer);
		}
		var delay = Math.min(4000, 400 * Math.pow(2, state.reconnectAttempt));
		state.reconnectAttempt++;
		state.reconnectTimer = setTimeout(function () {
			state.reconnectTimer = null;
			connect();
		}, delay);
	}

	function connect() {
		if (state.stopped) {
			return;
		}
		var url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
		var ws;
		try {
			ws = new WebSocket(url);
		} catch (err) {
			setConnection('reconnecting');
			scheduleReconnect();
			return;
		}
		state.ws = ws;
		ws.onopen = function () {
			if (state.ws !== ws) {
				return;
			}
			try {
				ws.send(JSON.stringify({ type: 'hello', id: state.me.id, session: state.me.session, name: state.me.name }));
			} catch (err) {
				/* onclose will trigger reconnect */
			}
		};
		ws.onmessage = function (event) {
			if (state.ws !== ws || typeof event.data !== 'string') {
				return;
			}
			var msg;
			try {
				msg = JSON.parse(event.data);
			} catch (err) {
				return;
			}
			if (msg && typeof msg.type === 'string') {
				handleServerMessage(msg);
			}
		};
		ws.onerror = function () {
			/* onclose handles status and reconnect */
		};
		ws.onclose = function (event) {
			if (state.ws !== ws) {
				return;
			}
			state.ws = null;
			onSocketClosed(event);
		};
	}

	function wsSend(obj) {
		var ws = state.ws;
		if (!ws || ws.readyState !== 1) {
			return false;
		}
		try {
			ws.send(JSON.stringify(obj));
			return true;
		} catch (err) {
			return false;
		}
	}

	function onSocketClosed(event) {
		state.wsReady = false;
		if (state.stopped) {
			return;
		}
		if (event && event.code === 4001) {
			state.stopped = true;
			state.pendingSend = null;
			setConnection('replaced');
			renderDevices();
			renderComposer();
			renderActivity();
			toast('这台设备已在另一个页面打开，请只保留一个页面。', 'error', 6000);
			return;
		}
		setConnection('reconnecting');
		renderDevices();
		renderComposer();
		renderActivity();
		scheduleReconnect();
	}

	/* ------------------------------------------------------------------
	 * Rendering: devices / composer
	 * ------------------------------------------------------------------ */

	function renderDevices() {
		var others = state.devices.filter(function (d) {
			return d && d.id !== state.me.id && typeof d.id === 'string' && typeof d.name === 'string';
		});
		others.sort(function (a, b) {
			return a.name.localeCompare(b.name, 'zh-Hans-CN') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
		});
		ui.onlineCount.textContent = state.devices.length ? state.devices.length + ' 台在线' : '— 台在线';
		ui.deviceList.textContent = '';

		var self = make('div', 'device-card is-self');
		var selfAvatar = make('span', 'avatar av-' + toneFor(state.me.id), initialOf(state.me.name));
		selfAvatar.setAttribute('aria-hidden', 'true');
		self.appendChild(selfAvatar);
		var selfCopy = make('span', 'device-copy');
		selfCopy.appendChild(make('strong', '', state.me.name));
		var selfMeta = make('span', 'device-meta');
		selfMeta.appendChild(make('i', 'online-dot'));
		selfMeta.appendChild(document.createTextNode('本机 · 可接收与发送'));
		selfCopy.appendChild(selfMeta);
		self.appendChild(selfCopy);
		self.appendChild(make('span', 'device-self-tag', '本机'));
		ui.deviceList.appendChild(self);

		others.forEach(function (dev) {
			var selected = state.selectedDeviceId === dev.id;
			var card = make('button', 'device-card' + (selected ? ' is-selected' : ''));
			card.type = 'button';
			card.dataset.deviceId = dev.id;
			card.setAttribute('aria-pressed', selected ? 'true' : 'false');
			card.setAttribute('aria-label', '选择 ' + dev.name + ' 作为接收设备');
			var av = make('span', 'avatar av-' + toneFor(dev.id), initialOf(dev.name));
			av.setAttribute('aria-hidden', 'true');
			card.appendChild(av);
			var copy = make('span', 'device-copy');
			copy.appendChild(make('strong', '', dev.name));
			var meta = make('span', 'device-meta');
			meta.appendChild(make('i', 'online-dot'));
			meta.appendChild(document.createTextNode(selected ? '已选中 · 点按取消' : '在线 · 可直连'));
			copy.appendChild(meta);
			card.appendChild(copy);
			var check = make('span', 'device-check');
			if (selected) {
				check.appendChild(iconEl('check'));
			}
			card.appendChild(check);
			ui.deviceList.appendChild(card);
		});

		ui.deviceList.classList.toggle('is-stale', !state.wsReady);
		ui.deviceEmpty.hidden = others.length > 0;
	}

	function fileProblem(file) {
		if (!file) {
			return '请选择一个文件';
		}
		if (file.size > LIMITS.fileMax) {
			return '单个文件不能超过 100 GB';
		}
		var name = (file.name || '').trim();
		if (!name) {
			return '文件名无效';
		}
		if (runeCount(name) > LIMITS.fileNameRunes) {
			return '文件名过长（最多 255 个字符）';
		}
		return '';
	}

	function textTitleValue() {
		return (ui.textTitle.value || '').trim() || '文本消息';
	}

	function textProblem(body, title) {
		if (!body || !body.trim()) {
			return '请输入要发送的文本';
		}
		if (byteLength(body) > LIMITS.textMax) {
			return '文本超过 1 MB 上限';
		}
		if (runeCount(title || '文本消息') > LIMITS.titleRunes) {
			return '标题过长（最多 80 个字符）';
		}
		return '';
	}

	function updateTextCount() {
		var body = ui.textBody.value || '';
		var bytes = byteLength(body);
		ui.textCount.textContent = runeCount(body) + ' 字 · ' + formatSize(bytes);
		ui.textCount.classList.toggle('is-over', bytes > LIMITS.textMax);
		ui.textLimitHint.textContent = bytes > LIMITS.textMax ? '已超过 1 MB 上限' : '最多 1 MB';
	}

	function updateCompatUI() {
		var msg = compatMessage();
		ui.compatBanner.hidden = !msg;
		ui.compatText.textContent = msg;
		if (isFileSystemPickerAvailable()) {
			ui.fileSaveNote.hidden = false;
			ui.fileSaveNote.className = 'field-note';
			ui.fileSaveNote.textContent = '接收方接受文件时可以选择保存位置，数据边接收边写入本地磁盘。';
		} else {
			ui.fileSaveNote.hidden = false;
			ui.fileSaveNote.className = 'field-note is-warn';
			ui.fileSaveNote.textContent = '当前浏览器不能直接写入磁盘：接收文件会在完成后生成下载，超大文件会先占用接收设备的内存。';
		}
	}

	function renderComposer() {
		var target = selectedDevice();
		var busy = !!state.pendingSend;
		var tab = state.tab;
		var isFile = tab === 'file';

		ui.tabFile.classList.toggle('is-active', isFile);
		ui.tabText.classList.toggle('is-active', !isFile);
		ui.tabFile.setAttribute('aria-selected', isFile ? 'true' : 'false');
		ui.tabText.setAttribute('aria-selected', isFile ? 'false' : 'true');
		ui.tabFile.disabled = busy;
		ui.tabText.disabled = busy;
		ui.filePane.hidden = !isFile;
		ui.textPane.hidden = isFile;
		ui.dropzone.classList.toggle('is-disabled', busy);
		ui.fileInput.disabled = busy;
		ui.clearFileBtn.disabled = busy;
		ui.textTitle.disabled = busy;
		ui.textBody.disabled = busy;

		ui.composeTitle.textContent = target ? '发送给 ' + target.name : '先选择接收设备';
		ui.composeHint.textContent = target
			? '已选中 ' + target.name + '，对方接受后才会开始建立直连。'
			: '在左侧点选一台在线设备，即可开始发送。';

		if (state.file) {
			ui.fileChip.hidden = false;
			ui.fileName.textContent = (state.file.name || '未命名文件').trim() || '未命名文件';
			ui.fileSize.textContent = formatSize(state.file.size);
		} else {
			ui.fileChip.hidden = true;
		}
		updateTextCount();

		var canSend = false;
		var label = '选择设备后发送';
		if (busy) {
			label = '正在发送请求…';
		} else if (!webrtcUsable) {
			label = supportsWebRTC ? '请使用 HTTPS 访问' : '浏览器不支持直传';
		} else if (!state.wsReady) {
			label = '信令连接中断';
		} else if (!target) {
			label = '选择设备后发送';
		} else if (isFile) {
			if (!state.file) {
				label = '选择文件后发送';
			} else {
				var fProblem = fileProblem(state.file);
				if (fProblem) {
					label = '文件不可发送';
				} else {
					canSend = true;
					label = '发送文件';
				}
			}
		} else {
			var body = ui.textBody.value || '';
			if (!body.trim()) {
				label = '输入文本后发送';
			} else {
				var tProblem = textProblem(body, textTitleValue());
				if (tProblem) {
					label = byteLength(body) > LIMITS.textMax ? '文本超过 1 MB' : '内容不可发送';
				} else {
					canSend = true;
					label = '发送文本';
				}
			}
		}
		ui.sendBtn.disabled = !canSend || busy || !webrtcUsable;
		ui.sendBtnLabel.textContent = label;
	}

	/* ------------------------------------------------------------------
	 * Activity rendering
	 * ------------------------------------------------------------------ */

	function offerKindTile(offer) {
		var tile = make('span', 'offer-kind' + (offer.kind === 'text' ? ' kind-text' : ''));
		tile.appendChild(iconEl(offer.kind === 'text' ? 'text' : 'file'));
		return tile;
	}

	function offerTop(offer, statusPill) {
		var top = make('div', 'offer-top');
		top.appendChild(offerKindTile(offer));
		var copy = make('div', 'offer-copy');
		copy.appendChild(make('strong', 'offer-name', offer.name));
		var meta = make('div', 'offer-meta');
		if (offer.role === 'sender') {
			appendMeta(meta, formatMeta('发给 ' + peerName(offer.to, offer.toName), offer.kind === 'text' ? '文本' : formatSize(offer.size), timeAgo(offer.createdAt)));
		} else {
			appendMeta(meta, formatMeta('来自 ' + peerName(offer.from, offer.fromName), offer.kind === 'text' ? '文本' : formatSize(offer.size), timeAgo(offer.createdAt)));
		}
		copy.appendChild(meta);
		top.appendChild(copy);
		top.appendChild(statusPill);
		return top;
	}

	function progressInfo(offer) {
		if (offer.state !== 'accepted') {
			return null;
		}
		var total = Number(offer.size) || 0;
		if (offer.phase === 'connecting' || !offer.pc) {
			return {
				indeterminate: true,
				pct: 0,
				label: '正在建立点对点直连…',
				detail: 'WebRTC 直连 · 数据由浏览器直接传输'
			};
		}
		if (offer.role === 'sender') {
			var acked = Math.min(Number(offer.ackedBytes) || 0, total);
			var pct = total === 0 ? (offer.sentAll ? 100 : 0) : Math.min(100, Math.floor(acked / total * 100));
			var label = offer.sentAll ? '已全部发出，等待对方保存…' : '正在点对点发送…';
			return {
				indeterminate: false,
				pct: pct,
				label: label,
				detail: formatSize(acked) + ' / ' + formatSize(total) + ' 已确认'
			};
		}
		var got = Math.min(Number(offer.receivedBytes) || 0, total);
		var rPct = total === 0 ? 100 : Math.min(100, Math.floor(got / total * 100));
		var rLabel = offer.phase === 'saving' ? '正在完成保存…' : (offer.headerSeen ? '正在点对点接收…' : '直连已建立，等待数据…');
		return {
			indeterminate: false,
			pct: rPct,
			label: rLabel,
			detail: formatSize(got) + ' / ' + formatSize(total) + ' 已接收'
		};
	}

	function transferLive(offer) {
		var box = make('div', 'transfer-live');
		var info = progressInfo(offer) || { indeterminate: true, pct: 0, label: '', detail: '' };
		var top = make('div', 'transfer-top');
		var label = make('span', '', '');
		label.dataset.tp = 'label';
		label.textContent = info.label;
		var pct = make('span', 'pct', '');
		pct.dataset.tp = 'pct';
		pct.textContent = info.indeterminate ? '连接中' : info.pct + '%';
		top.appendChild(label);
		top.appendChild(pct);
		box.appendChild(top);
		var track = make('div', 'progress-track');
		var bar = make('span', 'progress-bar' + (info.indeterminate ? ' is-indeterminate' : ''));
		bar.dataset.tp = 'bar';
		if (!info.indeterminate) {
			bar.style.width = info.pct + '%';
		}
		track.appendChild(bar);
		box.appendChild(track);
		var bottom = make('div', 'transfer-bottom');
		var detail = make('span', '', info.detail);
		detail.dataset.tp = 'detail';
		bottom.appendChild(detail);
		box.appendChild(bottom);
		return box;
	}

	function scheduleProgress(offer) {
		if (offer.progressRaf || typeof window.requestAnimationFrame !== 'function') {
			if (typeof window.requestAnimationFrame !== 'function') {
				updateProgressDom(offer);
			}
			return;
		}
		offer.progressRaf = window.requestAnimationFrame(function () {
			offer.progressRaf = 0;
			updateProgressDom(offer);
		});
	}

	function updateProgressDom(offer) {
		var card = document.querySelector('[data-offer-card="' + offer.id + '"]');
		if (!card) {
			return;
		}
		var info = progressInfo(offer);
		if (!info) {
			return;
		}
		var label = card.querySelector('[data-tp="label"]');
		var pct = card.querySelector('[data-tp="pct"]');
		var bar = card.querySelector('[data-tp="bar"]');
		var detail = card.querySelector('[data-tp="detail"]');
		if (!label || !pct || !bar || !detail) {
			return;
		}
		label.textContent = info.label;
		pct.textContent = info.indeterminate ? '连接中' : info.pct + '%';
		bar.classList.toggle('is-indeterminate', !!info.indeterminate);
		if (!info.indeterminate) {
			bar.style.width = info.pct + '%';
		}
		detail.textContent = info.detail;
	}

	function addSaveNote(card, text, iconName, cls) {
		var note = make('div', 'save-note' + (cls ? ' ' + cls : ''));
		note.appendChild(iconEl(iconName || 'shield'));
		note.appendChild(make('span', '', text));
		card.appendChild(note);
	}

	function renderPendingCard(offer) {
		var card = make('article', 'offer-card is-pending');
		card.dataset.offerCard = offer.id;
		card.dataset.offerId = offer.id;
		card.appendChild(offerTop(offer, pill('等待确认', 'pill-warm', true)));
		var offline = !state.wsReady || state.stopped;
		if (state.stopped) {
			addSaveNote(card, '此页面已失效：这台设备已在另一个页面打开，请使用新页面操作。', 'alert', 'is-error');
		} else if (offline) {
			addSaveNote(card, '信令连接已断开，正在自动重连；重新连上后才能接受。', 'alert', 'is-warn');
		}
		if (offer.kind === 'file' && offer.size >= 128 * 1024 * 1024 && !isFileSystemPickerAvailable()) {
			addSaveNote(card, '较大文件：当前浏览器会先把它缓存在接收设备内存中，建议用桌面版 Chrome / Edge 接收。', 'alert', 'is-warn');
		}
		var actions = make('div', 'offer-actions');
		var accept = button('accept', offer.id, '接受', 'check', 'btn-accent');
		var decline = button('decline', offer.id, '拒绝', 'x', 'btn-soft');
		actions.appendChild(accept);
		var direct = null;
		if (offer.kind === 'file' && isFileSystemPickerAvailable()) {
			// Fallback for desktop browsers whose native save picker is blocked
			// or misbehaves: receive in memory, then download when complete.
			direct = button('accept-direct', offer.id, '直接接收下载', 'download', 'btn-ghost');
			direct.title = '不选择保存位置；接收完成后自动下载。大文件会先占用接收设备内存。';
			actions.appendChild(direct);
		}
		actions.appendChild(decline);
		if (offline) {
			accept.disabled = true;
			decline.disabled = true;
			if (direct) {
				direct.disabled = true;
			}
		}
		card.appendChild(actions);
		return card;
	}

	function renderReceivedCard(offer) {
		var failed = offer.state === 'failed';
		var card = make('article', 'offer-card' + (failed ? ' is-failed' : ''));
		card.dataset.offerCard = offer.id;
		card.dataset.offerId = offer.id;
		var statusPill;
		if (offer.state === 'accepted') {
			statusPill = pill('直连中', 'pill-ok', true);
		} else if (offer.state === 'completed') {
			statusPill = pill('已完成', 'pill-ok', false);
		} else if (offer.state === 'cancelled') {
			statusPill = pill('已取消', 'pill-muted', false);
		} else {
			statusPill = pill('未完成', 'pill-danger', false);
		}
		card.appendChild(offerTop(offer, statusPill));

		if (offer.state === 'accepted') {
			card.appendChild(transferLive(offer));
			var activeActions = make('div', 'offer-actions');
			activeActions.appendChild(button('cancel', offer.id, '取消接收', 'x', 'btn-ghost btn-danger'));
			card.appendChild(activeActions);
			return card;
		}

		if (offer.state === 'completed') {
			if (offer.kind === 'text') {
				card.appendChild(make('pre', 'text-content', offer.textContent || ''));
				var textActions = make('div', 'offer-actions');
				textActions.appendChild(button('copy-text', offer.id, '复制文本', 'copy', 'btn-accent'));
				textActions.appendChild(button('save-text', offer.id, '保存 .txt', 'save', 'btn-soft'));
				var spacer = make('span', 'spacer');
				textActions.appendChild(spacer);
				textActions.appendChild(button('clear', offer.id, '清除', 'trash', 'btn-ghost'));
				card.appendChild(textActions);
			} else if (offer.savedToDisk) {
				addSaveNote(card, '已保存到本地：' + (offer.savedName || offer.name), 'check', '');
				var savedActions = make('div', 'offer-actions');
				savedActions.appendChild(button('clear', offer.id, '清除记录', 'trash', 'btn-soft'));
				card.appendChild(savedActions);
			} else if (offer.blob) {
				var memoryNote = offer.autoDownloaded
					? '已触发下载；如果没有弹出保存框，请点“保存文件”或右键另存。文件目前仍占用本机内存，保存后请清除记录。'
					: '接收完成，点击“保存文件”下载到本地。文件在清除记录或刷新页面后会释放。';
				addSaveNote(card, memoryNote, 'download', offer.autoDownloaded ? '' : 'is-warn');
				var fileActions = make('div', 'offer-actions');
				fileActions.appendChild(button('save-file', offer.id, '保存文件', 'download', 'btn-accent'));
				fileActions.appendChild(make('span', 'spacer'));
				fileActions.appendChild(button('clear', offer.id, '清除', 'trash', 'btn-ghost'));
				card.appendChild(fileActions);
			} else {
				addSaveNote(card, '文件内容已经释放或不可用，请对方重新发送。', 'alert', 'is-error');
				var missingActions = make('div', 'offer-actions');
				missingActions.appendChild(button('clear', offer.id, '清除', 'trash', 'btn-ghost'));
				card.appendChild(missingActions);
			}
			return card;
		}

		if (offer.state === 'cancelled') {
			addSaveNote(card, '这次传输已取消。', 'x', '');
		} else {
			addSaveNote(card, (offer.error || reasonText(offer.reason, 'failed')) + '。', 'alert', 'is-error');
		}
		var doneActions = make('div', 'offer-actions');
		doneActions.appendChild(button('clear', offer.id, '清除', 'trash', 'btn-ghost'));
		card.appendChild(doneActions);
		return card;
	}

	function renderOutgoingCard(offer) {
		var failed = offer.state === 'failed';
		var card = make('article', 'offer-card' + (offer.state === 'pending' ? ' is-pending' : '') + (failed ? ' is-failed' : ''));
		card.dataset.offerCard = offer.id;
		card.dataset.offerId = offer.id;
		var statusPill;
		if (offer.state === 'pending') {
			statusPill = pill('等待确认', 'pill-warm', true);
		} else if (offer.state === 'accepted') {
			statusPill = pill('已接受', 'pill-ok', true);
		} else if (offer.state === 'completed') {
			statusPill = pill('已送达', 'pill-ok', false);
		} else if (offer.state === 'declined') {
			statusPill = pill('已拒绝', 'pill-danger', false);
		} else if (offer.state === 'cancelled') {
			statusPill = pill('已取消', 'pill-muted', false);
		} else {
			statusPill = pill('未完成', 'pill-danger', false);
		}
		card.appendChild(offerTop(offer, statusPill));

		if (offer.state === 'pending') {
			var pendingActions = make('div', 'offer-actions');
			pendingActions.appendChild(button('cancel', offer.id, '取消请求', 'x', 'btn-ghost btn-danger'));
			card.appendChild(pendingActions);
			return card;
		}

		if (offer.state === 'accepted') {
			card.appendChild(transferLive(offer));
			var activeActions = make('div', 'offer-actions');
			activeActions.appendChild(button('cancel', offer.id, '取消传输', 'x', 'btn-ghost btn-danger'));
			card.appendChild(activeActions);
			return card;
		}

		if (offer.state === 'completed') {
			addSaveNote(card, offer.kind === 'text' ? '对方已接收文本。' : '对方已完整接收并保存文件。', 'check', '');
		} else if (offer.state === 'declined') {
			addSaveNote(card, '对方拒绝了这次请求。', 'x', '');
		} else if (offer.state === 'cancelled') {
			addSaveNote(card, '这次传输已取消。', 'x', '');
		} else {
			addSaveNote(card, (offer.error || reasonText(offer.reason, 'failed')) + '。', 'alert', 'is-error');
		}
		var finishedActions = make('div', 'offer-actions');
		finishedActions.appendChild(button('clear', offer.id, '清除', 'trash', 'btn-ghost'));
		card.appendChild(finishedActions);
		return card;
	}

	function pendingCount() {
		var count = 0;
		state.offers.forEach(function (offer) {
			if (offer.role === 'receiver' && offer.state === 'pending') {
				count++;
			}
		});
		return count;
	}

	function updateTitle() {
		var count = pendingCount();
		ui.pendingBadge.hidden = count === 0;
		ui.pendingBadge.textContent = count ? count + ' 个待确认' : '';
		document.title = count ? '（' + count + '）待确认 · 局域网快传' : '局域网快传 · LanShare P2P';
	}

	function renderActivity() {
		var incoming = [];
		var outgoing = [];
		state.offers.forEach(function (offer) {
			if (offer.role === 'receiver') {
				incoming.push(offer);
			} else {
				outgoing.push(offer);
			}
		});
		var pending = incoming.filter(function (o) {
			return o.state === 'pending';
		}).sort(function (a, b) {
			return (b.createdAt || 0) - (a.createdAt || 0);
		});
		var received = incoming.filter(function (o) {
			return o.state !== 'pending' && (o.state === 'accepted' || o.state === 'completed' || o.everAccepted);
		}).sort(activitySort);
		outgoing.sort(activitySort);

		ui.pendingList.textContent = '';
		pending.forEach(function (o) {
			ui.pendingList.appendChild(renderPendingCard(o));
		});
		ui.pendingGroup.hidden = pending.length === 0;

		ui.receivedList.textContent = '';
		received.forEach(function (o) {
			ui.receivedList.appendChild(renderReceivedCard(o));
		});
		ui.receivedGroup.hidden = received.length === 0;

		ui.outgoingList.textContent = '';
		outgoing.forEach(function (o) {
			ui.outgoingList.appendChild(renderOutgoingCard(o));
		});
		ui.outgoingGroup.hidden = outgoing.length === 0;

		ui.activityEmpty.hidden = pending.length + received.length + outgoing.length > 0;
		updateTitle();
	}

	function activitySort(a, b) {
		var rank = { accepted: 0, pending: 1, completed: 2, failed: 3, cancelled: 4, declined: 5 };
		var ra = rank[a.state] === undefined ? 9 : rank[a.state];
		var rb = rank[b.state] === undefined ? 9 : rank[b.state];
		if (ra !== rb) {
			return ra - rb;
		}
		var ta = Math.max(a.updatedLocal || 0, (a.createdAt || 0) * 1000);
		var tb = Math.max(b.updatedLocal || 0, (b.createdAt || 0) * 1000);
		if (ta !== tb) {
			return tb - ta;
		}
		return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
	}

	/* ------------------------------------------------------------------
	 * Text/reason helpers
	 * ------------------------------------------------------------------ */

	function reasonText(reason, stateName) {
		if (reason === 'user') {
			return stateName === 'cancelled' ? '已取消' : '对方取消了传输';
		}
		return REASON_TEXT[reason] || '传输未完成';
	}

	function cancelReasonText(reason, by) {
		if (reason === 'user') {
			return by === state.me.id ? '已取消' : '对方取消了传输';
		}
		return REASON_TEXT[reason] || '传输未完成';
	}

	function errorText(code) {
		return ERROR_TEXT[code] || '操作失败，请稍后重试';
	}

	function knownReason(reason) {
		var value = String(reason || '');
		return Object.prototype.hasOwnProperty.call(REASON_TEXT, value) && /^[a-z_]{1,32}$/.test(value) ? value : 'transfer_failed';
	}

	/* ------------------------------------------------------------------
	 * Local offer model and lifecycle
	 * ------------------------------------------------------------------ */

	function createLocalOffer(serverOffer, role) {
		var now = Date.now();
		var offer = {
			id: serverOffer.id,
			from: serverOffer.from,
			to: serverOffer.to,
			fromName: serverOffer.fromName || '',
			toName: serverOffer.toName || '',
			kind: serverOffer.kind,
			name: serverOffer.name,
			size: Number(serverOffer.size) || 0,
			state: serverOffer.state || 'pending',
			createdAt: Number(serverOffer.createdAt) || Math.floor(now / 1000),
			role: role,
			phase: '',
			error: '',
			reason: '',
			everAccepted: serverOffer.state === 'accepted',
			senderStarted: false,
			receiverStarted: false,
			busy: false,
			sinkHandle: null,
			sink: null,
			finishedSink: null,
			blob: null,
			blobUrl: null,
			textContent: '',
			savedToDisk: false,
			savedName: '',
			autoDownloaded: false,
			autoDownloadTried: false,
			memoryBytes: 0,
			pc: null,
			dc: null,
			connectTimer: null,
			idleTimer: null,
			iceTimer: null,
			signalQueue: [],
			signalChain: Promise.resolve(),
			outSignals: [],
			remoteSet: false,
			headerSeen: false,
			finishing: false,
			sentBytes: 0,
			ackedBytes: 0,
			receivedBytes: 0,
			lastAckSent: 0,
			sentAll: false,
			lastProgressAt: 0,
			ackWaiters: [],
			queue: Promise.resolve(),
			progressRaf: 0,
			sourceFile: null,
			sourceText: null,
			updatedLocal: now
		};
		return offer;
	}

	function touch(offer) {
		offer.updatedLocal = Date.now();
	}

	function wakeAckWaiters(offer) {
		var waiters = offer.ackWaiters || [];
		offer.ackWaiters = [];
		waiters.forEach(function (resolve) {
			try {
				resolve();
			} catch (err) {
				/* ignore */
			}
		});
	}

	function cleanupPeer(offer, abortSink) {
		if (offer.connectTimer) {
			clearTimeout(offer.connectTimer);
			offer.connectTimer = null;
		}
		if (offer.idleTimer) {
			clearInterval(offer.idleTimer);
			offer.idleTimer = null;
		}
		if (offer.iceTimer) {
			clearTimeout(offer.iceTimer);
			offer.iceTimer = null;
		}
		wakeAckWaiters(offer);
		if (offer.dc) {
			var dc = offer.dc;
			offer.dc = null;
			dc.onopen = null;
			dc.onmessage = null;
			dc.onclose = null;
			dc.onerror = null;
			try {
				dc.close();
			} catch (err) {
				/* ignore */
			}
		}
		if (offer.pc) {
			var pc = offer.pc;
			offer.pc = null;
			pc.onicecandidate = null;
			pc.onconnectionstatechange = null;
			pc.oniceconnectionstatechange = null;
			pc.ondatachannel = null;
			try {
				pc.close();
			} catch (err) {
				/* ignore */
			}
		}
		offer.remoteSet = false;
		offer.signalQueue = [];
		offer.signalChain = Promise.resolve();
		offer.headerSeen = false;
		offer.finishing = false;
		if (abortSink) {
			var sink = offer.sink;
			offer.sink = null;
			offer.sinkHandle = null;
			if (sink && sink.mode === 'fs' && sink.writer) {
				try {
					var result = sink.writer.abort();
					if (result && typeof result.catch === 'function') {
						result.catch(function () {});
					}
				} catch (err) {
					/* ignore */
				}
			}
		}
	}

	function endOffer(offer, newState, reason, options) {
		if (!offer || isTerminal(offer.state)) {
			return;
		}
		var opts = options || {};
		offer.state = newState;
		offer.reason = reason || '';
		offer.error = opts.errorText !== undefined ? opts.errorText : (newState === 'declined' ? '' : reasonText(reason, newState));
		offer.phase = 'ended';
		offer.busy = false;
		touch(offer);
		cleanupPeer(offer, true);
		offer.sourceFile = null;
		offer.sourceText = null;
		if (opts.notify) {
			wsSend({ type: 'cancel', offerId: offer.id, reason: sanitizeReason(reason || 'user') });
		}
		renderActivity();
		if (opts.toast) {
			toast(opts.toast, newState === 'failed' ? 'error' : 'info');
		}
	}

	function failTransfer(offer, reason, options) {
		if (!offer || isTerminal(offer.state)) {
			return;
		}
		var opts = options || {};
		var why = knownReason(reason);
		var newState = why === 'user' ? 'cancelled' : 'failed';
		if (opts.notify !== false && newState === 'failed') {
			wsSend({ type: 'cancel', offerId: offer.id, reason: why });
		}
		endOffer(offer, newState, why, {
			notify: false,
			errorText: opts.errorText !== undefined ? opts.errorText : reasonText(why, newState)
		});
		if (opts.toast !== null) {
			toast(reasonText(why, newState), newState === 'failed' ? 'error' : 'info');
		}
	}

	function markOfferCompleted(offer, options) {
		if (!offer || offer.state === 'completed' || isTerminal(offer.state)) {
			return;
		}
		var opts = options || {};
		offer.state = 'completed';
		offer.phase = 'done';
		offer.busy = false;
		offer.error = '';
		offer.reason = '';
		offer.completedAt = Date.now();
		offer.lastProgressAt = Date.now();
		touch(offer);
		offer.sourceFile = null;
		offer.sourceText = null;
		wakeAckWaiters(offer);
		if (opts.sendDone) {
			wsSend({ type: 'done', offerId: offer.id });
		}
		if (opts.deferCleanupMs) {
			setTimeout(function () {
				if (offer.state === 'completed') {
					cleanupPeer(offer, false);
				}
			}, opts.deferCleanupMs);
		} else {
			cleanupPeer(offer, false);
		}
		renderActivity();
		if (opts.toast) {
			toast(opts.toast, 'info');
		}
	}

	function removeLocalOffer(offer) {
		if (!offer) {
			return;
		}
		cleanupPeer(offer, true);
		if (offer.blobUrl) {
			try {
				URL.revokeObjectURL(offer.blobUrl);
			} catch (err) {
				/* ignore */
			}
		}
		offer.blobUrl = null;
		offer.blob = null;
		offer.textContent = '';
		offer.sourceFile = null;
		offer.sourceText = null;
		state.offers.delete(offer.id);
		renderActivity();
	}

	/* ------------------------------------------------------------------
	 * WebSocket message handling
	 * ------------------------------------------------------------------ */

	function filterDevices(list) {
		var out = [];
		if (!Array.isArray(list)) {
			return out;
		}
		var seen = {};
		for (var i = 0; i < list.length; i++) {
			var d = list[i];
			if (!d || typeof d.id !== 'string' || typeof d.name !== 'string' || !/^[0-9a-f]{16,40}$/.test(d.id) || seen[d.id]) {
				continue;
			}
			seen[d.id] = true;
			out.push({ id: d.id, name: d.name });
		}
		return out;
	}

	function handleServerMessage(msg) {
		switch (msg.type) {
			case 'welcome':
				handleWelcome(msg);
				break;
			case 'presence':
				handlePresence(msg);
				break;
			case 'offer':
				handleIncomingOffer(msg);
				break;
			case 'offerSent':
				handleOfferSent(msg);
				break;
			case 'accepted':
				handleAccepted(msg);
				break;
			case 'declined':
				handleDeclined(msg);
				break;
			case 'signal':
				handleSignalMessage(msg);
				break;
			case 'cancelled':
				handleCancelled(msg);
				break;
			case 'completed':
				handleCompleted(msg);
				break;
			case 'error':
				handleServerError(msg);
				break;
			default:
				break;
		}
	}

	function handleWelcome(msg) {
		state.wsReady = true;
		state.everConnected = true;
		state.reconnectAttempt = 0;
		setConnection('online');
		state.devices = filterDevices(msg.devices);
		var serverOffers = Array.isArray(msg.offers) ? msg.offers.filter(validServerOffer) : [];
		reconcilePendingSend(serverOffers);
		reconcileServerOffers(serverOffers);
		if (state.selectedDeviceId && !state.devices.some(function (d) { return d.id === state.selectedDeviceId && d.id !== state.me.id; })) {
			state.selectedDeviceId = null;
		}
		renderDevices();
		renderComposer();
		renderActivity();
	}

	function reconcilePendingSend(serverOffers) {
		var ps = state.pendingSend;
		if (!ps) {
			return;
		}
		var found = null;
		for (var i = 0; i < serverOffers.length; i++) {
			if (serverOffers[i].id === ps.offer.id) {
				found = serverOffers[i];
				break;
			}
		}
		if (!found) {
			state.pendingSend = null;
			toast('刚才的请求没有送达，内容仍保留在输入框中，可以重新发送。', 'error', 5000);
			return;
		}
		var offer = state.offers.get(found.id);
		if (!offer) {
			offer = createLocalOffer(found, 'sender');
			if (ps.kind === 'file') {
				offer.sourceFile = ps.file;
			} else {
				offer.sourceText = ps.text;
			}
			state.offers.set(offer.id, offer);
		}
		state.pendingSend = null;
		if (ps.kind === 'file') {
			if (state.tab === 'file') {
				state.file = null;
				ui.fileInput.value = '';
			}
		} else if (state.tab === 'text') {
			ui.textTitle.value = '';
			ui.textBody.value = '';
		}
	}

	function reconcileServerOffers(serverOffers) {
		var map = new Map();
		for (var i = 0; i < serverOffers.length; i++) {
			map.set(serverOffers[i].id, serverOffers[i]);
		}

		state.offers.forEach(function (offer) {
			var so = map.get(offer.id);
			if (isTerminal(offer.state)) {
				if (so) {
					if (offer.state === 'completed') {
						wsSend({ type: 'done', offerId: offer.id });
					} else if (offer.state === 'failed' || offer.state === 'cancelled') {
						wsSend({ type: 'cancel', offerId: offer.id, reason: sanitizeReason(offer.reason || 'user') });
					}
				}
				return;
			}
			if (!so) {
				endOffer(offer, 'failed', 'signaling_lost', { notify: false });
				return;
			}
			if (so.fromName) {
				offer.fromName = so.fromName;
			}
			if (so.toName) {
				offer.toName = so.toName;
			}
			if (offer.role === 'sender' && offer.state === 'pending' && so.state === 'accepted') {
				offer.state = 'accepted';
				offer.phase = 'connecting';
				offer.everAccepted = true;
				offer.busy = false;
				touch(offer);
				startSender(offer);
			} else if (offer.role === 'receiver' && offer.state === 'pending' && so.state === 'accepted') {
				offer.state = 'accepted';
				offer.phase = 'connecting';
				offer.everAccepted = true;
				offer.busy = false;
				touch(offer);
				prepareReceiver(offer);
			} else if (offer.role === 'sender' && offer.state === 'accepted' && so.state === 'accepted' && !offer.senderStarted) {
				startSender(offer);
			} else if (offer.role === 'receiver' && offer.state === 'accepted' && so.state === 'accepted' && !offer.receiverStarted) {
				prepareReceiver(offer);
			} else if (offer.role === 'receiver' && offer.state === 'accepted' && so.state === 'pending') {
				wsSend({ type: 'accept', offerId: offer.id });
			}
		});

		for (var j = 0; j < serverOffers.length; j++) {
			var so2 = serverOffers[j];
			if (state.offers.has(so2.id)) {
				continue;
			}
			if (so2.to !== state.me.id && so2.from !== state.me.id) {
				continue;
			}
			if (so2.state === 'pending') {
				var role = so2.from === state.me.id ? 'sender' : 'receiver';
				var adopted = createLocalOffer(so2, role);
				state.offers.set(adopted.id, adopted);
				if (role === 'receiver') {
					toast('收到来自 ' + peerName(adopted.from, adopted.fromName) + ' 的传输请求。', 'info');
				}
			} else {
				wsSend({ type: 'cancel', offerId: so2.id, reason: 'signaling_lost' });
			}
		}

		state.offers.forEach(function (offer) {
			if (offer.state === 'accepted' && offer.pc && offer.outSignals && offer.outSignals.length) {
				var queued = offer.outSignals;
				offer.outSignals = [];
				for (var k = 0; k < queued.length; k++) {
					wsSend({ type: 'signal', offerId: offer.id, signal: queued[k] });
				}
			}
		});
	}

	function handlePresence(msg) {
		var wasSelected = selectedDevice();
		state.devices = filterDevices(msg.devices);
		var current = selectedDevice();
		if (wasSelected && !current && state.selectedDeviceId) {
			state.selectedDeviceId = null;
			toast('接收设备已离线，请重新选择。', 'error');
		}
		renderDevices();
		renderComposer();
		renderActivity();
	}

	function handleIncomingOffer(msg) {
		var o = msg.offer;
		if (!validServerOffer(o) || o.to !== state.me.id) {
			return;
		}
		if (state.offers.has(o.id)) {
			return;
		}
		var offer = createLocalOffer(o, 'receiver');
		offer.state = 'pending';
		state.offers.set(o.id, offer);
		toast('收到来自 ' + peerName(o.from, o.fromName) + ' 的' + (o.kind === 'file' ? '文件' : '文本') + '请求。', 'info');
		renderActivity();
	}

	function handleOfferSent(msg) {
		var o = msg.offer;
		if (!validServerOffer(o) || o.from !== state.me.id) {
			return;
		}
		var offer = state.offers.get(o.id);
		var wasNew = false;
		if (!offer) {
			offer = createLocalOffer(o, 'sender');
			wasNew = true;
		}
		var ps = state.pendingSend && state.pendingSend.offer.id === o.id ? state.pendingSend : null;
		if (ps) {
			if (ps.kind === 'file') {
				offer.sourceFile = ps.file;
			} else {
				offer.sourceText = ps.text;
			}
			state.pendingSend = null;
			if (ps.kind === 'file') {
				if (state.tab === 'file') {
					state.file = null;
					ui.fileInput.value = '';
				}
			} else if (state.tab === 'text') {
				ui.textTitle.value = '';
				ui.textBody.value = '';
			}
		}
		if (wasNew) {
			offer.state = 'pending';
			state.offers.set(offer.id, offer);
		}
		if (ps) {
			toast('请求已发给 ' + peerName(o.to, o.toName) + '，等待对方确认。', 'info');
		}
		renderComposer();
		renderActivity();
	}

	function handleAccepted(msg) {
		var offer = state.offers.get(msg.offerId);
		if (!offer) {
			return;
		}
		if (offer.state === 'pending') {
			offer.state = 'accepted';
			offer.phase = 'connecting';
			offer.busy = false;
			offer.everAccepted = true;
			touch(offer);
		}
		if (offer.state !== 'accepted') {
			return;
		}
		if (offer.role === 'sender') {
			startSender(offer);
		} else {
			prepareReceiver(offer);
		}
		renderActivity();
	}

	function handleDeclined(msg) {
		var offer = state.offers.get(msg.offerId);
		if (!offer) {
			return;
		}
		if (offer.role === 'sender') {
			if (!isTerminal(offer.state)) {
				endOffer(offer, 'declined', '', { notify: false });
				toast('对方拒绝了这次请求。', 'info');
			}
		} else {
			removeLocalOffer(offer);
			toast('已拒绝这次请求。', 'info');
		}
	}

	function handleSignalMessage(msg) {
		var offer = state.offers.get(msg.offerId);
		if (!offer || offer.state !== 'accepted' || !msg.signal) {
			return;
		}
		var expected = offer.role === 'sender' ? offer.to : offer.from;
		if (msg.from !== expected) {
			return;
		}
		if (!offer.pc) {
			return;
		}
		offer.signalChain = offer.signalChain.then(function () {
			return handleSignal(offer, msg.signal);
		}).catch(function () {
			if (offer.state === 'accepted') {
				failTransfer(offer, 'connection_failed');
			}
		});
	}

	function handleCancelled(msg) {
		var offer = state.offers.get(msg.offerId);
		if (!offer || isTerminal(offer.state)) {
			return;
		}
		var reason = typeof msg.reason === 'string' ? msg.reason : 'user';
		var by = msg.by || '';
		if (offer.role === 'receiver' && offer.state === 'pending') {
			removeLocalOffer(offer);
			if (by !== state.me.id) {
				toast(cancelReasonText(reason, by), reason === 'user' ? 'info' : 'error');
			}
			return;
		}
		var newState = reason === 'user' ? 'cancelled' : 'failed';
		var message = cancelReasonText(reason, by);
		touch(offer);
		endOffer(offer, newState, reason, { notify: false, errorText: message });
		if (by !== state.me.id) {
			toast(message, newState === 'failed' ? 'error' : 'info');
		}
	}

	function handleCompleted(msg) {
		var offer = state.offers.get(msg.offerId);
		if (!offer || isTerminal(offer.state)) {
			return;
		}
		// A receiver must only finish after it has written/assembled every byte
		// itself. A premature "done" from the sender must not mark it complete.
		if (offer.role === 'receiver') {
			return;
		}
		markOfferCompleted(offer, { sendDone: false, toast: null });
	}

	function handleServerError(msg) {
		var code = typeof msg.code === 'string' ? msg.code : 'unknown';
		var offerId = typeof msg.offerId === 'string' ? msg.offerId : '';
		if (offerId && state.pendingSend && state.pendingSend.offer.id === offerId) {
			state.pendingSend = null;
			toast(errorText(code), 'error');
			renderComposer();
			return;
		}
		if (offerId) {
			var offer = state.offers.get(offerId);
			if (offer) {
				if (isTerminal(offer.state)) {
					return;
				}
				var vanished = code === 'not_found' || code === 'invalid_state' || code === 'forbidden';
				if (offer.state === 'pending' && (vanished || code === 'peer_offline')) {
					if (offer.role === 'receiver') {
						removeLocalOffer(offer);
					} else {
						endOffer(offer, 'failed', code, { notify: false });
					}
					toast(errorText(code), 'error');
					return;
				}
				if (offer.role === 'receiver' && offer.state === 'accepted' && !offer.remoteSet && (vanished || code === 'peer_offline')) {
					removeLocalOffer(offer);
					toast(errorText(code), 'error');
					return;
				}
				if (offer.state === 'accepted' && (vanished || code === 'peer_offline' || code === 'bad_signal')) {
					failTransfer(offer, code === 'bad_signal' ? 'connection_failed' : 'transfer_failed', { notify: false });
					toast(errorText(code), 'error');
					return;
				}
				toast(errorText(code), 'error');
				return;
			}
		}
		if (code === 'not_found' || code === 'invalid_state') {
			return;
		}
		toast(errorText(code), 'error');
	}

	/* ------------------------------------------------------------------
	 * WebRTC: signaling and peer connection setup
	 * ------------------------------------------------------------------ */

	function sendSignal(offer, signal) {
		if (wsSend({ type: 'signal', offerId: offer.id, signal: signal })) {
			return;
		}
		if (!offer.outSignals) {
			offer.outSignals = [];
		}
		if (offer.outSignals.length < 200) {
			offer.outSignals.push(signal);
		}
	}

	function clearOfferTimers(offer) {
		if (offer.connectTimer) {
			clearTimeout(offer.connectTimer);
			offer.connectTimer = null;
		}
		if (offer.idleTimer) {
			clearInterval(offer.idleTimer);
			offer.idleTimer = null;
		}
		if (offer.iceTimer) {
			clearTimeout(offer.iceTimer);
			offer.iceTimer = null;
		}
	}

	function startOfferTimers(offer) {
		clearOfferTimers(offer);
		offer.lastProgressAt = Date.now();
		offer.connectTimer = setTimeout(function () {
			offer.connectTimer = null;
			if (offer.state === 'accepted' && (!offer.dc || offer.dc.readyState !== 'open')) {
				failTransfer(offer, 'connection_timeout');
			}
		}, CONNECT_TIMEOUT);
		offer.idleTimer = setInterval(function () {
			if (offer.state !== 'accepted') {
				return;
			}
			if (Date.now() - offer.lastProgressAt > IDLE_TIMEOUT) {
				failTransfer(offer, 'transfer_timeout');
			}
		}, 2000);
	}

	function makePeer(offer) {
		var pc = new RTCPeerConnection({ iceServers: [], iceCandidatePoolSize: 0 });
		offer.pc = pc;
		pc.onicecandidate = function (event) {
			if (offer.pc !== pc || offer.state !== 'accepted' || !event.candidate) {
				return;
			}
			var candidate;
			try {
				candidate = typeof event.candidate.toJSON === 'function' ? event.candidate.toJSON() : event.candidate;
			} catch (err) {
				candidate = null;
			}
			if (candidate) {
				sendSignal(offer, { kind: 'candidate', candidate: candidate });
			}
		};
		pc.onconnectionstatechange = function () {
			if (offer.pc !== pc) {
				return;
			}
			if (pc.connectionState === 'failed') {
				failTransfer(offer, 'connection_failed');
			}
		};
		pc.oniceconnectionstatechange = function () {
			if (offer.pc !== pc) {
				return;
			}
			if (offer.iceTimer) {
				clearTimeout(offer.iceTimer);
				offer.iceTimer = null;
			}
			if (pc.iceConnectionState === 'failed') {
				failTransfer(offer, 'connection_failed');
			} else if (pc.iceConnectionState === 'disconnected') {
				offer.iceTimer = setTimeout(function () {
					offer.iceTimer = null;
					if (offer.pc === pc && offer.state === 'accepted' && pc.iceConnectionState === 'disconnected') {
						failTransfer(offer, 'connection_failed');
					}
				}, ICE_DISCONNECT_TIMEOUT);
			}
		};
		return pc;
	}

	function handleSignal(offer, signal) {
		if (!offer.pc || offer.state !== 'accepted' || !signal || typeof signal !== 'object') {
			return Promise.resolve();
		}
		if (signal.kind === 'description' && signal.description) {
			var desc = signal.description;
			if (!desc.type || typeof desc.sdp !== 'string') {
				return Promise.reject(new Error('bad_description'));
			}
			if (offer.remoteSet) {
				return Promise.resolve();
			}
			return offer.pc.setRemoteDescription({ type: desc.type, sdp: desc.sdp }).then(function () {
				if (offer.state !== 'accepted' || !offer.pc) {
					return;
				}
				offer.remoteSet = true;
				var queued = offer.signalQueue || [];
				offer.signalQueue = [];
				var chain = Promise.resolve();
				queued.forEach(function (candidate) {
					chain = chain.then(function () {
						if (!offer.pc || offer.state !== 'accepted') {
							return;
						}
						return offer.pc.addIceCandidate(candidate).catch(function () {});
					});
				});
				return chain.then(function () {
					if (desc.type !== 'offer' || !offer.pc || offer.state !== 'accepted') {
						return;
					}
					return offer.pc.createAnswer().then(function (answer) {
						return offer.pc.setLocalDescription(answer);
					}).then(function () {
						if (!offer.pc || offer.state !== 'accepted') {
							return;
						}
						var local = offer.pc.localDescription;
						sendSignal(offer, { kind: 'description', description: { type: local.type, sdp: local.sdp } });
					});
				});
			});
		}
		if (signal.kind === 'candidate' && signal.candidate) {
			if (!offer.remoteSet) {
				offer.signalQueue.push(signal.candidate);
				return Promise.resolve();
			}
			return offer.pc.addIceCandidate(signal.candidate).catch(function () {});
		}
		return Promise.resolve();
	}

	function startSender(offer) {
		if (!offer || offer.role !== 'sender' || offer.state !== 'accepted' || offer.senderStarted) {
			return;
		}
		offer.senderStarted = true;
		offer.everAccepted = true;
		offer.phase = 'connecting';
		offer.ackedBytes = 0;
		offer.sentBytes = 0;
		offer.sentAll = false;
		offer.ackWaiters = [];
		offer.lastProgressAt = Date.now();
		touch(offer);

		var sourceSize;
		if (offer.kind === 'text') {
			if (typeof offer.sourceText !== 'string') {
				failTransfer(offer, 'source_missing');
				return;
			}
			sourceSize = byteLength(offer.sourceText);
		} else {
			if (!offer.sourceFile) {
				failTransfer(offer, 'source_missing');
				return;
			}
			sourceSize = offer.sourceFile.size;
		}
		if (sourceSize !== offer.size) {
			failTransfer(offer, 'source_changed');
			return;
		}

		var pc;
		try {
			pc = makePeer(offer);
		} catch (err) {
			failTransfer(offer, 'webrtc_unavailable');
			return;
		}
		var dc;
		try {
			dc = pc.createDataChannel('lanshare', { ordered: true });
		} catch (err) {
			failTransfer(offer, 'webrtc_unavailable');
			return;
		}
		offer.dc = dc;
		dc.binaryType = 'arraybuffer';
		dc.bufferedAmountLowThreshold = LOW_BUFFER;
		dc.onopen = function () {
			if (offer.dc !== dc || offer.pc !== pc || offer.state !== 'accepted') {
				return;
			}
			if (offer.connectTimer) {
				clearTimeout(offer.connectTimer);
				offer.connectTimer = null;
			}
			offer.phase = 'transferring';
			offer.lastProgressAt = Date.now();
			scheduleProgress(offer);
			sendPayload(offer, pc, dc).catch(function (err) {
				if (offer.state === 'accepted' && offer.dc === dc) {
					failTransfer(offer, knownReason(err && err.message));
				}
			});
		};
		dc.onmessage = function (event) {
			if (offer.dc !== dc || offer.state !== 'accepted') {
				return;
			}
			handleSenderData(offer, event.data);
		};
		dc.onclose = function () {
			if (offer.dc === dc && offer.state === 'accepted') {
				failTransfer(offer, 'transfer_failed');
			}
		};
		dc.onerror = function () {
			if (offer.dc === dc && offer.state === 'accepted') {
				failTransfer(offer, 'transfer_failed');
			}
		};
		startOfferTimers(offer);
		renderActivity();

		pc.createOffer().then(function (sdp) {
			if (offer.pc !== pc || offer.state !== 'accepted') {
				return null;
			}
			return pc.setLocalDescription(sdp);
		}).then(function () {
			if (!offer.pc || offer.pc !== pc || offer.state !== 'accepted') {
				return;
			}
			var local = pc.localDescription;
			if (local && local.type && local.sdp) {
				sendSignal(offer, { kind: 'description', description: { type: local.type, sdp: local.sdp } });
			}
		}).catch(function () {
			if (offer.pc === pc && offer.state === 'accepted') {
				failTransfer(offer, 'connection_failed');
			}
		});
	}

	function prepareReceiver(offer) {
		if (!offer || offer.role !== 'receiver' || offer.state !== 'accepted' || offer.receiverStarted) {
			return;
		}
		offer.receiverStarted = true;
		offer.everAccepted = true;
		offer.phase = 'connecting';
		offer.headerSeen = false;
		offer.receivedBytes = 0;
		offer.lastAckSent = 0;
		offer.ackWaiters = [];
		offer.queue = Promise.resolve();
		offer.lastProgressAt = Date.now();
		touch(offer);

		var pc;
		try {
			pc = makePeer(offer);
		} catch (err) {
			failTransfer(offer, 'webrtc_unavailable');
			return;
		}
		pc.ondatachannel = function (event) {
			if (offer.pc !== pc || offer.state !== 'accepted') {
				try {
					event.channel.close();
				} catch (err) {
					/* ignore */
				}
				return;
			}
			if (offer.dc) {
				return;
			}
			var dc = event.channel;
			dc.binaryType = 'arraybuffer';
			offer.dc = dc;
			dc.onopen = function () {
				if (offer.dc === dc && offer.pc === pc && offer.state === 'accepted') {
					if (offer.connectTimer) {
						clearTimeout(offer.connectTimer);
						offer.connectTimer = null;
					}
					offer.phase = 'transferring';
					offer.lastProgressAt = Date.now();
					scheduleProgress(offer);
				}
			};
			dc.onmessage = function (msgEvent) {
				if (offer.state !== 'accepted') {
					return;
				}
				var data = msgEvent.data;
				offer.queue = offer.queue.then(function () {
					return handleReceiverData(offer, data);
				}).catch(function (err) {
					if (offer.state === 'accepted') {
						failTransfer(offer, knownReason(err && err.message));
					}
				});
			};
			dc.onclose = function () {
				if (offer.dc === dc && offer.state === 'accepted') {
					failTransfer(offer, 'transfer_failed');
				}
			};
			dc.onerror = function () {
				if (offer.dc === dc && offer.state === 'accepted') {
					failTransfer(offer, 'transfer_failed');
				}
			};
			if (dc.readyState === 'open' && offer.connectTimer) {
				clearTimeout(offer.connectTimer);
				offer.connectTimer = null;
				offer.phase = 'transferring';
			}
		};
		startOfferTimers(offer);
		renderActivity();
	}

	/* ------------------------------------------------------------------
	 * WebRTC: sending bytes with a bounded flow-control window
	 * ------------------------------------------------------------------ */

	function waitForAckSignal(offer) {
		return new Promise(function (resolve) {
			if (!offer.ackWaiters) {
				offer.ackWaiters = [];
			}
			offer.ackWaiters.push(resolve);
		});
	}

	function waitForBufferDrain(offer, dc) {
		if (offer.dc !== dc || offer.state !== 'accepted' || dc.readyState !== 'open' || dc.bufferedAmount <= MAX_BUFFERED) {
			return Promise.resolve();
		}
		return new Promise(function (resolve) {
			var settled = false;
			var timer = null;
			function finish() {
				if (settled) {
					return;
				}
				settled = true;
				dc.removeEventListener('bufferedamountlow', check);
				if (timer) {
					clearInterval(timer);
				}
				resolve();
			}
			function check() {
				if (settled) {
					return;
				}
				if (offer.dc !== dc || offer.state !== 'accepted' || dc.readyState !== 'open' || dc.bufferedAmount <= MAX_BUFFERED) {
					finish();
				}
			}
			dc.addEventListener('bufferedamountlow', check);
			timer = setInterval(check, 200);
		});
	}

	function readSourceChunk(offer, preEncodedText, start, end) {
		if (offer.kind === 'text') {
			if (!preEncodedText) {
				return Promise.reject(new Error('source_missing'));
			}
			return Promise.resolve(preEncodedText.slice(start, end).buffer);
		}
		var file = offer.sourceFile;
		if (!file) {
			return Promise.reject(new Error('source_missing'));
		}
		return file.slice(start, end).arrayBuffer().catch(function () {
			throw new Error('source_unreadable');
		});
	}

	async function sendPayload(offer, pc, dc) {
		var size = offer.size;
		var textBytes = null;
		if (offer.kind === 'text') {
			if (typeof offer.sourceText !== 'string') {
				throw new Error('source_missing');
			}
			textBytes = new TextEncoder().encode(offer.sourceText);
			if (textBytes.byteLength !== size) {
				throw new Error('source_changed');
			}
		} else {
			if (!offer.sourceFile || offer.sourceFile.size !== size) {
				throw new Error(offer.sourceFile ? 'source_changed' : 'source_missing');
			}
		}
		if (offer.dc !== dc || dc.readyState !== 'open' || offer.state !== 'accepted') {
			return;
		}
		offer.ackedBytes = 0;
		offer.sentBytes = 0;
		offer.sentAll = false;
		offer.ackWaiters = [];
		offer.lastProgressAt = Date.now();

		dc.send(JSON.stringify({ t: 'h', v: 1, id: offer.id, kind: offer.kind, name: offer.name, size: size }));
		var offset = 0;
		while (offset < size) {
			if (offer.state !== 'accepted' || offer.dc !== dc || dc.readyState !== 'open') {
				return;
			}
			while (offer.state === 'accepted' && offer.dc === dc && offset - offer.ackedBytes >= SEND_WINDOW) {
				await waitForAckSignal(offer);
			}
			if (offer.state !== 'accepted' || offer.dc !== dc || dc.readyState !== 'open') {
				return;
			}
			var end = Math.min(offset + CHUNK_SIZE, size);
			var buffer = await readSourceChunk(offer, textBytes, offset, end);
			if (!buffer || buffer.byteLength !== end - offset) {
				throw new Error('source_changed');
			}
			if (offer.state !== 'accepted' || offer.dc !== dc || dc.readyState !== 'open') {
				return;
			}
			await waitForBufferDrain(offer, dc);
			if (offer.state !== 'accepted' || offer.dc !== dc || dc.readyState !== 'open') {
				return;
			}
			dc.send(buffer);
			offset = end;
			offer.sentBytes = offset;
			offer.lastProgressAt = Date.now();
			scheduleProgress(offer);
		}
		offer.sentAll = true;
		offer.lastProgressAt = Date.now();
		scheduleProgress(offer);
	}

	function handleSenderData(offer, data) {
		if (typeof data !== 'string') {
			return;
		}
		var msg;
		try {
			msg = JSON.parse(data);
		} catch (err) {
			return;
		}
		if (!msg || typeof msg !== 'object') {
			return;
		}
		if (msg.t === 'a' && typeof msg.n === 'number' && isFinite(msg.n)) {
			var acked = Math.max(0, Math.min(offer.size, Math.floor(msg.n)));
			if (acked > offer.ackedBytes) {
				offer.ackedBytes = acked;
			}
			offer.lastProgressAt = Date.now();
			var waiters = offer.ackWaiters || [];
			offer.ackWaiters = [];
			waiters.forEach(function (resolve) {
				resolve();
			});
			scheduleProgress(offer);
			return;
		}
		if (msg.t === 'd') {
			markOfferCompleted(offer, { sendDone: true, toast: null });
			return;
		}
		if (msg.t === 'e') {
			failTransfer(offer, knownReason(msg.reason));
		}
	}

	/* ------------------------------------------------------------------
	 * WebRTC: receiving bytes
	 * ------------------------------------------------------------------ */

	function concatChunks(chunks, total) {
		var out = new Uint8Array(total);
		var offset = 0;
		for (var i = 0; i < chunks.length; i++) {
			var chunk = chunks[i];
			if (offset + chunk.byteLength > total) {
				throw new Error('protocol_error');
			}
			out.set(chunk, offset);
			offset += chunk.byteLength;
		}
		if (offset !== total) {
			throw new Error('protocol_error');
		}
		return out;
	}

	async function initReceiverSink(offer) {
		if (offer.kind === 'text') {
			offer.sink = { mode: 'memory', chunks: [] };
			return;
		}
		if (offer.sinkHandle) {
			try {
				var writer = await offer.sinkHandle.createWritable();
				offer.sink = { mode: 'fs', handle: offer.sinkHandle, writer: writer };
				return;
			} catch (err) {
				offer.sinkHandle = null;
				toast('无法写入所选保存位置，将改为接收完成后下载。', 'error', 5000);
			}
		}
		offer.sink = { mode: 'memory', chunks: [] };
	}

	function sendDataAck(offer) {
		if (offer.dc && offer.dc.readyState === 'open') {
			try {
				offer.dc.send(JSON.stringify({ t: 'a', n: offer.receivedBytes }));
			} catch (err) {
				/* the close handler will surface failures */
			}
		}
	}

	async function handleReceiverData(offer, data) {
		if (offer.state !== 'accepted') {
			return;
		}
		if (typeof data === 'string') {
			var msg;
			try {
				msg = JSON.parse(data);
			} catch (err) {
				throw new Error('protocol_error');
			}
			if (!msg || msg.t !== 'h' || offer.headerSeen) {
				throw new Error('protocol_error');
			}
			if (msg.v !== 1 || msg.id !== offer.id || msg.kind !== offer.kind || msg.size !== offer.size || msg.name !== offer.name) {
				throw new Error('protocol_error');
			}
			offer.headerSeen = true;
			offer.phase = 'transferring';
			offer.lastProgressAt = Date.now();
			await initReceiverSink(offer);
			if (offer.size === 0) {
				await finishReceiver(offer);
			}
			scheduleProgress(offer);
			return;
		}
		if (!offer.headerSeen || !offer.sink) {
			throw new Error('protocol_error');
		}
		var chunk;
		if (data instanceof ArrayBuffer) {
			chunk = new Uint8Array(data);
		} else if (ArrayBuffer.isView(data)) {
			chunk = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
		} else {
			throw new Error('protocol_error');
		}
		if (offer.receivedBytes + chunk.byteLength > offer.size) {
			throw new Error('protocol_error');
		}
		if (offer.sink.mode === 'fs') {
			try {
				await offer.sink.writer.write(chunk);
			} catch (err) {
				throw new Error('save_failed');
			}
		} else {
			offer.sink.chunks.push(chunk);
		}
		offer.receivedBytes += chunk.byteLength;
		offer.lastProgressAt = Date.now();
		if (offer.receivedBytes === offer.size || offer.receivedBytes - offer.lastAckSent >= ACK_STEP) {
			offer.lastAckSent = offer.receivedBytes;
			sendDataAck(offer);
		}
		if (offer.receivedBytes === offer.size) {
			await finishReceiver(offer);
		}
		scheduleProgress(offer);
	}

	async function finishReceiver(offer) {
		if (offer.finishing || offer.state !== 'accepted' || !offer.sink) {
			return;
		}
		offer.finishing = true;
		offer.phase = 'saving';
		scheduleProgress(offer);
		try {
			if (offer.sink.mode === 'fs') {
				await offer.sink.writer.close();
				offer.savedToDisk = true;
				offer.savedName = (offer.sink.handle && offer.sink.handle.name) || offer.name;
			} else if (offer.kind === 'text') {
				var bytes = concatChunks(offer.sink.chunks, offer.size);
				var decoder = new TextDecoder('utf-8', { fatal: true });
				offer.textContent = decoder.decode(bytes);
			} else {
				var blob = new Blob(offer.sink.chunks, { type: 'application/octet-stream' });
				offer.blob = blob;
				offer.memoryBytes = blob.size;
				offer.blobUrl = URL.createObjectURL(blob);
			}
		} catch (err) {
			offer.finishing = false;
			throw new Error('save_failed');
		}
		offer.finishing = false;
		offer.phase = 'done';
		offer.lastProgressAt = Date.now();
		offer.completedAt = Date.now();
		offer.sink = null;
		offer.sinkHandle = null;
		if (offer.dc && offer.dc.readyState === 'open') {
			try {
				offer.dc.send(JSON.stringify({ t: 'a', n: offer.size }));
			} catch (err) {
				/* done message below is best effort; server completion is authoritative */
			}
			try {
				offer.dc.send(JSON.stringify({ t: 'd' }));
			} catch (err) {
				/* ignore */
			}
		}
		markOfferCompleted(offer, { sendDone: true, toast: null, deferCleanupMs: 700 });
		if (offer.kind === 'file' && offer.blob && !offer.autoDownloadTried) {
			offer.autoDownloadTried = true;
			setTimeout(function () {
				if (offer.state === 'completed' && offer.blobUrl) {
					offer.autoDownloaded = true;
					try {
						triggerDownload(offer.blobUrl, safeFileName(offer.name, 'file'));
					} catch (err) {
						/* the explicit save button remains available */
					}
					renderActivity();
				}
			}, 220);
		}
	}

	/* ------------------------------------------------------------------
	 * User actions
	 * ------------------------------------------------------------------ */

	async function acceptOffer(offer, directDownload) {
		if (!offer || offer.role !== 'receiver' || offer.state !== 'pending' || offer.busy) {
			return;
		}
		if (!state.wsReady) {
			toast('信令连接中断，请稍后再试。', 'error');
			return;
		}
		offer.busy = true;
		var handle = null;
		if (offer.kind === 'file' && !directDownload && isFileSystemPickerAvailable()) {
			try {
				/* Call the picker synchronously in the click gesture. */
				handle = await window.showSaveFilePicker({ suggestedName: safeFileName(offer.name, 'file') });
			} catch (err) {
				if (err && err.name === 'AbortError') {
					offer.busy = false;
					return;
				}
				handle = null;
				toast('无法打开保存位置选择器，将在接收完成后提供下载。', 'info', 4500);
			}
		}
		if (!state.offers.has(offer.id) || offer.state !== 'pending') {
			offer.busy = false;
			return;
		}
		if (!state.wsReady) {
			offer.busy = false;
			toast('信令连接中断，请稍后再试。', 'error');
			return;
		}
		offer.sinkHandle = handle;
		offer.busy = false;
		offer.state = 'accepted';
		offer.phase = 'connecting';
		offer.everAccepted = true;
		offer.lastProgressAt = Date.now();
		touch(offer);
		if (!wsSend({ type: 'accept', offerId: offer.id })) {
			offer.state = 'pending';
			offer.phase = '';
			offer.sinkHandle = null;
			offer.everAccepted = false;
			offer.busy = false;
			toast('信令连接中断，请稍后再试。', 'error');
			renderActivity();
			return;
		}
		prepareReceiver(offer);
		renderActivity();
	}

	function declineOffer(offer) {
		if (!offer || offer.role !== 'receiver' || offer.state !== 'pending' || offer.busy) {
			return;
		}
		if (!state.wsReady) {
			toast('信令连接中断，请稍后再试。', 'error');
			return;
		}
		offer.busy = true;
		if (!wsSend({ type: 'decline', offerId: offer.id })) {
			offer.busy = false;
			toast('信令连接中断，请稍后再试。', 'error');
			return;
		}
	}

	function cancelOffer(offer) {
		if (!offer || isTerminal(offer.state) || offer.state === 'pending' && offer.role === 'receiver') {
			return;
		}
		if (offer.state === 'accepted' && !window.confirm('确定取消正在进行的传输吗？')) {
			return;
		}
		touch(offer);
		endOffer(offer, 'cancelled', 'user', { notify: true });
		toast('已取消。', 'info');
	}

	async function copyText(text) {
		var value = String(text || '');
		try {
			if (navigator.clipboard && window.isSecureContext && typeof navigator.clipboard.writeText === 'function') {
				await navigator.clipboard.writeText(value);
				return true;
			}
		} catch (err) {
			/* fall back to execCommand below */
		}
		var area = null;
		try {
			area = document.createElement('textarea');
			area.value = value;
			area.setAttribute('readonly', '');
			area.style.position = 'fixed';
			area.style.left = '-9999px';
			area.style.top = '0';
			document.body.appendChild(area);
			area.focus();
			area.select();
			area.setSelectionRange(0, value.length);
			return document.execCommand('copy');
		} catch (err) {
			return false;
		} finally {
			if (area && area.parentNode) {
				area.parentNode.removeChild(area);
			}
		}
	}

	function triggerDownload(url, filename) {
		var link = document.createElement('a');
		link.href = url;
		link.download = filename || 'download';
		link.rel = 'noopener';
		link.style.display = 'none';
		document.body.appendChild(link);
		link.click();
		setTimeout(function () {
			if (link.parentNode) {
				link.parentNode.removeChild(link);
			}
		}, 0);
	}

	function saveTextFile(offer) {
		if (!offer || offer.state !== 'completed' || offer.kind !== 'text') {
			return;
		}
		var blob = new Blob(['\ufeff', offer.textContent || ''], { type: 'text/plain;charset=utf-8' });
		var url = URL.createObjectURL(blob);
		triggerDownload(url, safeFileName(offer.name || '文本消息', '文本消息') + '.txt');
		setTimeout(function () {
			URL.revokeObjectURL(url);
		}, 60000);
	}

	function saveReceivedFile(offer) {
		if (!offer || offer.state !== 'completed' || offer.kind !== 'file' || !offer.blobUrl) {
			toast('文件内容已不可用。', 'error');
			return;
		}
		triggerDownload(offer.blobUrl, safeFileName(offer.name, 'file'));
	}

	function onActivityClick(event) {
		var target = event.target && event.target.closest ? event.target.closest('button[data-action]') : null;
		if (!target || target.disabled) {
			return;
		}
		var offer = state.offers.get(target.dataset.id);
		if (!offer) {
			return;
		}
		var action = target.dataset.action;
		if (action === 'accept') {
			acceptOffer(offer);
		} else if (action === 'accept-direct') {
			acceptOffer(offer, true);
		} else if (action === 'decline') {
			declineOffer(offer);
		} else if (action === 'cancel') {
			cancelOffer(offer);
		} else if (action === 'clear') {
			if (!isTerminal(offer.state)) {
				return;
			}
			removeLocalOffer(offer);
		} else if (action === 'copy-text') {
			copyText(offer.textContent || '').then(function (ok) {
				toast(ok ? '文本已复制到剪贴板。' : '复制失败，请手动选择文本复制。', ok ? 'info' : 'error');
			});
		} else if (action === 'save-text') {
			saveTextFile(offer);
		} else if (action === 'save-file') {
			saveReceivedFile(offer);
		}
	}

	function pickFile(file) {
		if (state.pendingSend) {
			return;
		}
		if (!file) {
			state.file = null;
			renderComposer();
			return;
		}
		var problem = fileProblem(file);
		if (problem) {
			toast(problem, 'error');
			ui.fileInput.value = '';
			state.file = null;
		} else {
			state.file = file;
		}
		renderComposer();
	}

	function sendCurrentOffer() {
		if (state.pendingSend) {
			return;
		}
		var target = selectedDevice();
		if (!target) {
			toast('请先选择接收设备。', 'error');
			return;
		}
		if (!state.wsReady) {
			toast('信令连接已断开，请稍候再试。', 'error');
			return;
		}
		if (!webrtcUsable) {
			toast(compatMessage(), 'error', 5000);
			return;
		}
		var pending;
		if (state.tab === 'file') {
			var problem = fileProblem(state.file);
			if (problem) {
				toast(problem, 'error');
				return;
			}
			var fileName = state.file.name.trim();
			pending = {
				kind: 'file',
				file: state.file,
				text: null,
				offer: {
					id: randomHex(12),
					to: target.id,
					kind: 'file',
					name: fileName,
					size: state.file.size
				}
			};
		} else {
			var body = ui.textBody.value || '';
			var title = textTitleValue();
			var tProblem = textProblem(body, title);
			if (tProblem) {
				toast(tProblem, 'error');
				return;
			}
			pending = {
				kind: 'text',
				file: null,
				text: body,
				offer: {
					id: randomHex(12),
					to: target.id,
					kind: 'text',
					name: title,
					size: byteLength(body)
				}
			};
		}
		state.pendingSend = pending;
		if (!wsSend({ type: 'offer', offer: pending.offer })) {
			state.pendingSend = null;
			toast('信令连接已断开，请稍候再试。', 'error');
			renderComposer();
			return;
		}
		renderComposer();
	}

	/* ------------------------------------------------------------------
	 * Name modal
	 * ------------------------------------------------------------------ */

	function openNameModal() {
		ui.nameInput.value = state.me.name;
		ui.nameError.hidden = true;
		ui.nameError.textContent = '';
		ui.nameModal.hidden = false;
		state.nameModalOpen = true;
		document.body.classList.add('modal-open');
		setTimeout(function () {
			ui.nameInput.focus();
			ui.nameInput.select();
		}, 30);
	}

	function closeNameModal() {
		ui.nameModal.hidden = true;
		state.nameModalOpen = false;
		document.body.classList.remove('modal-open');
		ui.meButton.focus();
	}

	function saveNameFromModal() {
		var value = (ui.nameInput.value || '').trim();
		if (!validDeviceName(value)) {
			ui.nameError.hidden = false;
			ui.nameError.textContent = value ? '名称需为 1–24 个字符，且不能包含控制字符。' : '请输入设备名称。';
			ui.nameInput.focus();
			return;
		}
		state.me.name = value;
		storageSet(STORAGE_NAME, value);
		updateMeUI();
		closeNameModal();
		wsSend({ type: 'rename', name: value });
		renderDevices();
		renderComposer();
		renderActivity();
		toast('设备名称已更新。', 'info');
	}

	/* ------------------------------------------------------------------
	 * Event wiring and startup
	 * ------------------------------------------------------------------ */

	ui.meButton.addEventListener('click', openNameModal);
	ui.nameCancel.addEventListener('click', closeNameModal);
	ui.nameModalClose.addEventListener('click', closeNameModal);
	ui.nameModal.addEventListener('click', function (event) {
		if (event.target === ui.nameModal) {
			closeNameModal();
		}
	});
	ui.nameForm.addEventListener('submit', function (event) {
		event.preventDefault();
		saveNameFromModal();
	});
	ui.nameInput.addEventListener('keydown', function (event) {
		if (event.key === 'Escape') {
			closeNameModal();
		}
	});
	document.addEventListener('keydown', function (event) {
		if (event.key === 'Escape' && state.nameModalOpen) {
			closeNameModal();
		}
	});

	ui.deviceList.addEventListener('click', function (event) {
		var card = event.target && event.target.closest ? event.target.closest('button.device-card[data-device-id]') : null;
		if (!card) {
			return;
		}
		if (state.pendingSend) {
			toast('请等待当前请求发送完成。', 'info');
			return;
		}
		if (!state.wsReady) {
			toast('信令连接已断开，请稍候再试。', 'error');
			return;
		}
		var id = card.dataset.deviceId;
		if (!state.devices.some(function (d) { return d.id === id && d.id !== state.me.id; })) {
			return;
		}
		state.selectedDeviceId = state.selectedDeviceId === id ? null : id;
		renderDevices();
		renderComposer();
	});

	ui.tabFile.addEventListener('click', function () {
		if (state.pendingSend) {
			return;
		}
		state.tab = 'file';
		renderComposer();
	});
	ui.tabText.addEventListener('click', function () {
		if (state.pendingSend) {
			return;
		}
		state.tab = 'text';
		renderComposer();
	});
	ui.dropzone.addEventListener('click', function () {
		if (!state.pendingSend) {
			ui.fileInput.click();
		}
	});
	ui.dropzone.addEventListener('keydown', function (event) {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			if (!state.pendingSend) {
				ui.fileInput.click();
			}
		}
	});
	ui.fileInput.addEventListener('change', function () {
		if (state.pendingSend) {
			return;
		}
		pickFile(ui.fileInput.files && ui.fileInput.files[0] ? ui.fileInput.files[0] : null);
	});
	ui.clearFileBtn.addEventListener('click', function () {
		if (state.pendingSend) {
			return;
		}
		state.file = null;
		ui.fileInput.value = '';
		renderComposer();
	});
	ui.dropzone.addEventListener('dragenter', function (event) {
		event.preventDefault();
		if (!state.pendingSend) {
			ui.dropzone.classList.add('is-drag');
		}
	});
	ui.dropzone.addEventListener('dragover', function (event) {
		event.preventDefault();
		if (!state.pendingSend) {
			ui.dropzone.classList.add('is-drag');
		}
	});
	ui.dropzone.addEventListener('dragleave', function () {
		ui.dropzone.classList.remove('is-drag');
	});
	ui.dropzone.addEventListener('drop', function (event) {
		event.preventDefault();
		ui.dropzone.classList.remove('is-drag');
		if (state.pendingSend) {
			return;
		}
		var files = event.dataTransfer && event.dataTransfer.files;
		if (!files || !files.length) {
			return;
		}
		if (files.length > 1) {
			toast('目前一次只能发送一个文件，已选择第一个。', 'info');
		}
		pickFile(files[0]);
	});
	document.addEventListener('dragover', function (event) {
		if (event.dataTransfer && Array.prototype.indexOf.call(event.dataTransfer.types || [], 'Files') !== -1) {
			event.preventDefault();
		}
	});
	document.addEventListener('drop', function (event) {
		if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length) {
			event.preventDefault();
		}
	});
	ui.textBody.addEventListener('input', function () {
		updateTextCount();
		renderComposer();
	});
	ui.textTitle.addEventListener('input', function () {
		renderComposer();
	});
	ui.sendBtn.addEventListener('click', sendCurrentOffer);
	ui.pendingList.addEventListener('click', onActivityClick);
	ui.receivedList.addEventListener('click', onActivityClick);
	ui.outgoingList.addEventListener('click', onActivityClick);
	document.addEventListener('visibilitychange', function () {
		if (!document.hidden && !state.wsReady && !state.stopped && state.everConnected) {
			if (state.reconnectAttempt === 0) {
				connect();
			}
		}
	});

	updateMeUI();
	updateCompatUI();
	renderDevices();
	renderComposer();
	renderActivity();
	setConnection('connecting');
	connect();
})();
