/* Test harness: loads the extension's scripts into a sandbox (node:vm) with
   a fake chrome.* API, a replayable fetch and, for the content script, a
   tiny fake Amazon page. No packages needed: run with `node --test tests/`. */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures', 'sfpl.json');

function read(file) {
	return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

// Values from the sandbox have the sandbox's Object/Array prototypes, which
// assert.deepStrictEqual treats as different; compare plain copies.
function plain(value) {
	return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function fakeStorageArea(initial) {
	const data = Object.assign({}, initial);
	return {
		data,
		async get(key) {
			if (key === null) {
				return plain(data);
			}
			return key in data ? { [key]: plain(data[key]) } : {};
		},
		async set(items) {
			Object.assign(data, plain(items));
		},
		async remove(keys) {
			[].concat(keys).forEach(function(k) { delete data[k]; });
		}
	};
}

// A fetch that answers from recorded catalog responses. URLs with no
// recording are collected in `misses` (and fail the request), so a test can
// tell "no fixture" apart from a real lookup failure.
function replayFetch(responses) {
	const misses = [];
	async function fetch(url) {
		if (!(url in responses)) {
			misses.push(url);
			throw new Error('No fixture for '+url);
		}
		return { ok: true, status: 200, json: async function() { return plain(responses[url]); } };
	}
	fetch.misses = misses;
	return fetch;
}

function loadFixtures() {
	return JSON.parse(fs.readFileSync(FIXTURES, 'utf8')).responses;
}

// Loads ll-background.js (and, through importScripts, ll-libraries.js).
// Returns the sandbox, whose globals are the script's functions, plus:
//   session / sync  the fake storage areas
//   errors          what the script passed to console.error
//   listener()      the registered onMessage listener
//   setNow(ms)      pins Date.now() inside the sandbox
function loadBackground(options) {
	options = options || {};
	const errors = [];
	let listener = null;
	const session = fakeStorageArea();
	const sync = fakeStorageArea({ selectedLibrary: options.library || 'sfpl' });
	const sandbox = {
		console: { log: console.log, warn: function() {}, error: function() { errors.push([].slice.call(arguments)); } },
		URLSearchParams,
		fetch: options.fetch || replayFetch(loadFixtures()),
		chrome: {
			storage: { session, sync },
			runtime: { onMessage: { addListener: function(f) { listener = f; } } }
		}
	};
	vm.createContext(sandbox);
	sandbox.importScripts = function(file) {
		vm.runInContext(read(file), sandbox, { filename: file });
	};
	vm.runInContext(read('ll-background.js'), sandbox, { filename: 'll-background.js' });
	sandbox.session = session;
	sandbox.sync = sync;
	sandbox.errors = errors;
	sandbox.listener = function() { return listener; };
	sandbox.setNow = function(ms) {
		sandbox.__now = ms;
		vm.runInContext('Date.now = function() { return __now; };', sandbox);
	};
	return sandbox;
}

// A minimal stand-in for an Amazon product page: just the parts the content
// script reads. page fields (all optional):
//   url, title, byline        location.href, #productTitle, #bylineInfo text
//   details                   [label, value] rows of #detailBullets_feature_div
//   swatchHrefs               hrefs of the format-switcher (#tmmSwatches) links
function fakePage(page) {
	function el(tag) {
		return {
			tagName: tag,
			attributes: {},
			children: [],
			textContent: '',
			setAttribute(name, value) { this.attributes[name] = String(value); },
			getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; },
			appendChild(child) { this.children.push(child); return child; }
		};
	}
	const byline = page.byline === undefined ? null : Object.assign(el('div'), { textContent: page.byline });
	const title = page.title === undefined ? null : Object.assign(el('span'), { textContent: page.title });
	const detailItems = (page.details || []).map(function(row) {
		// Amazon's bullets wrap the colon in invisible direction marks.
		return Object.assign(el('li'), { textContent: row[0]+' ‏ : ‎ '+row[1] });
	});
	const swatches = (page.swatchHrefs || []).map(function(href) {
		const a = el('a');
		a.setAttribute('href', href);
		return a;
	});
	const document = {
		getElementById(id) {
			return id === 'bylineInfo' ? byline : id === 'productTitle' ? title : null;
		},
		querySelectorAll(selector) {
			if (selector.indexOf('#detailBullets_feature_div li') === 0) {
				return detailItems;
			}
			if (selector.indexOf('#tmmSwatches') === 0) {
				return swatches;
			}
			return [];
		},
		createElement: el,
		createTextNode(text) { return { textContent: text }; }
	};
	return { document, byline };
}

// Loads librarylookup.js against a fake page. Its top-level code runs at
// once, as on a real page load. Returns the sandbox plus:
//   messages      what it sent with chrome.runtime.sendMessage
//   reply(data)   answers the last message, as the service worker would
//   links()       the links it inserted into the byline, as plain objects
function loadContentScript(page) {
	page = page || {};
	const fake = fakePage(page);
	const messages = [];
	let callback = null;
	const sandbox = {
		console,
		location: { href: page.url || 'https://www.amazon.com/' },
		document: fake.document,
		chrome: {
			runtime: {
				lastError: undefined,
				sendMessage(message, cb) {
					messages.push(plain(message));
					callback = cb;
				}
			}
		}
	};
	vm.createContext(sandbox);
	vm.runInContext(read('librarylookup.js'), sandbox, { filename: 'librarylookup.js' });
	sandbox.messages = messages;
	sandbox.reply = function(data) { callback(data); };
	sandbox.links = function() {
		return (fake.byline ? fake.byline.children : [])
			.filter(function(c) { return c.tagName === 'a'; })
			.map(function(a) {
				return { text: a.children.map(function(t) { return t.textContent; }).join(''), href: a.attributes.href, title: a.attributes.title, target: a.attributes.target };
			});
	};
	return sandbox;
}

module.exports = { loadBackground, loadContentScript, replayFetch, loadFixtures, plain, FIXTURES };
