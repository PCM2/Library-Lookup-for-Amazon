/* Code for the background service worker of Library Lookup */

importScripts('ll-libraries.js');

// Converts an ISBN-10 to its equivalent ISBN-13, or passes an ISBN-13 through
// unchanged. Needed because BiblioCommons' search index doesn't reliably
// match a bare ISBN-10 query even when the title is in the catalog, and
// catalog records mix ISBN-10/ISBN-13 forms in their isbns list.
function toISBN13(isbn) {
	var digits = (isbn || '').toUpperCase();
	if (digits.length === 13) {
		return digits;
	}
	if (digits.length !== 10) {
		return null;
	}
	var core = '978'+digits.slice(0, 9);
	var sum = 0;
	for (var i = 0; i < 12; i++) {
		sum += parseInt(core[i], 10) * (i % 2 === 0 ? 1 : 3);
	}
	var check = (10 - (sum % 10)) % 10;
	return core+check;
}

// Cache of resolved lookups for this browser session, keyed by library slug
// and lookup id (an ISBN, or a "disc:..." id for DVDs/Blu-rays), so bouncing
// between formats/editions (or reloading) doesn't re-fetch from
// BiblioCommons for an answer that hasn't changed. Keying by slug too means
// switching libraries never serves a stale result cached under a different
// library. Only genuine successes are cached — chrome.storage.session is
// cleared automatically when the browser session ends, so entries never
// need an explicit expiry.
var CACHE_KEY_PREFIX = 'isbnCache:';

async function getCachedLookup(slug, id) {
	var key = CACHE_KEY_PREFIX+slug+':'+id;
	var stored = await chrome.storage.session.get(key);
	return stored[key] || null;
}

async function setCachedLookup(slug, id, data) {
	var key = CACHE_KEY_PREFIX+slug+':'+id;
	await chrome.storage.session.set({ [key]: data });
}

// Reads the user's selected library from chrome.storage.sync (so it follows
// them across Chrome installs), falling back to San Francisco Public if
// unset or no longer recognized. Re-read on every lookup rather than cached
// in memory, so a library switch in the options page takes effect on the
// very next lookup with no extra invalidation logic.
async function getSelectedLibrary() {
	var stored = await chrome.storage.sync.get('selectedLibrary');
	return llResolveLibrary(stored.selectedLibrary);
}

// Runs a gateway search and returns the matching bibs as an array.
async function searchBibs(library, query, params) {
	var res = await fetch(llApiURL(library, params)+encodeURIComponent(query));
	if (!res.ok) {
		throw new Error('lookup request failed with status '+res.status);
	}
	var json = await res.json();
	return Object.values((json.entities && json.entities.bibs) || {});
}

function isAvailable(bib) {
	var availability = bib.availability || {};
	return availability.statusType === 'AVAILABLE' && availability.availableCopies > 0;
}

// Builds the link text for a matched bib. On movie pages, noun names the
// format found ("Blu-ray", "DVD"), which may differ from the Amazon page's;
// book pages pass nothing and get the original wording.
function labelFor(bib, library, noun) {
	var availability = bib.availability || {};
	var where = " at the "+library.name+" Library";
	var subject = noun ? "The "+noun : null;
	if (isAvailable(bib)) {
		return (subject ? "Hey! "+subject+" is available" : "Hey! It's available")+where+"!";
	}
	if (availability.onOrderCopies > 0) {
		return (subject ? subject+" is on order" : "On order")+where+". Check again soon!";
	}
	return (subject ? subject+" is checked out" : "Checked out")+where+". Place a hold to get it next!";
}

async function doLookup(isbn) {
	var library = await getSelectedLibrary();
	var isbn13 = toISBN13(isbn);
	var queryISBN = isbn13 || isbn;

	var cached = await getCachedLookup(library.slug, queryISBN);
	if (cached) {
		return cached;
	}

	var data = {
		'isbn' : queryISBN,
		'hrefTitle' : null,
		'aLabel': null,
		'searchHref': llSearchURL(library)+encodeURIComponent(queryISBN)
	};

	try {
		var bibs = await searchBibs(library, queryISBN);

		var bib = bibs.find(function(b) {
			var isbns = (b.briefInfo && b.briefInfo.isbns) || [];
			return isbns.indexOf(isbn) !== -1 || isbns.some(function(x) {
				return toISBN13(x) === isbn13;
			});
		});

		if (!bib) {
			return null;
		}

		data.hrefTitle = bib.briefInfo.title;
		data.aLabel = labelFor(bib, library);

		await setCachedLookup(library.slug, queryISBN, data);
		return data;
	} catch (err) {
		// Network error, CORS failure, BiblioCommons downtime, bad JSON, etc.
		// Surface it in the same spot the success message would appear,
		// rather than failing silently.
		console.error('Library Lookup: lookup failed for ISBN '+queryISBN+':', err);
		data.aLabel = "Couldn't check the "+library.name+" Library right now. Try again later.";
		return data;
	}
}

/* ---- DVDs and Blu-rays ----
   Discs have no ISBN, but they do have a UPC. BiblioCommons records carry it
   (in the Syndetics jacket URL, and at some libraries in the isbns list),
   and a bare-UPC keyword search finds the exact disc. Amazon shows the UPC
   only sometimes (as "Item model number"), so when it's missing or the
   library doesn't own that exact disc, fall back to an exact-title search
   restricted to DVD/Blu-ray. */

var DISC_FORMAT_NAMES = { DVD: 'DVD', BLURAY: 'Blu-ray' };

function stripLeadingZeros(digits) {
	return String(digits || '').replace(/^0+/, '');
}

// All UPCs recorded on a bib, with leading zeros stripped so the 12-digit
// UPC-A and 13-digit zero-padded EAN forms compare equal.
function bibUPCs(bib) {
	var info = bib.briefInfo || {};
	var upcs = [];
	var jacket = info.jacket || {};
	['small', 'medium', 'large'].forEach(function(size) {
		var m = (jacket[size] || '').match(/[?&]upc=(\d+)/);
		if (m) {
			upcs.push(stripLeadingZeros(m[1]));
		}
	});
	(info.isbns || []).forEach(function(x) {
		if (/^\d{12,13}$/.test(x)) {
			upcs.push(stripLeadingZeros(x));
		}
	});
	return upcs;
}

// Lowercased, punctuation-free, leading-article-free form of a title, for
// exact comparison. Bracketed text is kept as words, so a library record
// titled "Oppenheimer [documentary]" doesn't match "Oppenheimer".
function normalizeTitle(title) {
	return String(title || '')
		.normalize('NFKD').replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/&/g, ' and ')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
		.replace(/^(the|a|an) /, '');
}

var INSTALLMENT_RE = /\b(part|season|series|volume|vol|episode|chapter|book|disc|collection)\b|\b[ivx]+\b|\d/i;

// Keeps the bibs whose title is the one wanted (already normalized).
// Catalogs put two kinds of thing in the subtitle:
//   - a different work: "The Godfather" / "Part III", "Breaking Bad" /
//     "The Complete First Season", "The Lord of the Rings" / "The Return
//     of the King";
//   - the same work: "Seven samurai" / "Shichinin no samurai" (original
//     title), "The Godfather" / "The Coppola Restoration" (edition).
// Title + subtitle matching the wanted title is always a match. Title alone
// matching is accepted only when the subtitle is empty or reads as the
// same work: it doesn't look like an installment, and the matches don't
// carry several different subtitles (which means a series of works).
function filterTitleMatches(bibs, wanted) {
	var exact = bibs.filter(function(b) {
		var info = b.briefInfo || {};
		return info.subtitle && normalizeTitle(info.title+' '+info.subtitle) === wanted;
	});
	if (exact.length) {
		return exact;
	}
	var loose = bibs.filter(function(b) {
		var info = b.briefInfo || {};
		return normalizeTitle(info.title) === wanted && !INSTALLMENT_RE.test(info.subtitle || '');
	});
	var subtitles = {};
	loose.forEach(function(b) {
		var sub = normalizeTitle(b.briefInfo.subtitle);
		if (sub) {
			subtitles[sub] = true;
		}
	});
	if (Object.keys(subtitles).length > 1) {
		loose = loose.filter(function(b) { return !normalizeTitle(b.briefInfo.subtitle); });
	}
	return loose;
}

// Picks the best of several matching bibs: same format as the Amazon page
// first, then a director match (for remakes that share a title), then
// whatever is available right now.
function pickBestDisc(bibs, format, directors) {
	function score(b) {
		var info = b.briefInfo || {};
		var groupKey = (info.groupKey || '').toLowerCase();
		var s = 0;
		if (info.format === format) {
			s += 4;
		}
		if (directors.some(function(d) { return groupKey.indexOf(d) !== -1; })) {
			s += 2;
		}
		if (isAvailable(b)) {
			s += 1;
		}
		return s;
	}
	return bibs.slice().sort(function(a, b) { return score(b) - score(a); })[0];
}

// Colons and quotes would be read as search syntax.
function titleQuery(title) {
	return title.replace(/[:"()\[\]]/g, ' ');
}

function bibFullTitle(bib) {
	var info = bib.briefInfo;
	return info.title+(info.subtitle ? ': '+info.subtitle : '');
}

// The exact disc by UPC, or null. Some libraries index only the 12-digit
// form, others only the zero-padded 13-digit form, so try both.
async function findDiscByUPC(library, upc, format, directors) {
	var forms = [upc.padStart(12, '0'), upc.padStart(13, '0')]
		.filter(function(f, i, all) { return all.indexOf(f) === i; });
	for (var i = 0; i < forms.length; i++) {
		var hits = (await searchBibs(library, forms[i])).filter(function(b) {
			return bibUPCs(b).indexOf(upc) !== -1;
		});
		if (hits.length) {
			return pickBestDisc(hits, format, directors);
		}
	}
	return null;
}

// Discs with the exact title, best one per format, keyed by format
// ({ DVD: bib, BLURAY: bib }). Tries each candidate title in turn and stops
// at the first that matches anything.
async function findDiscsByTitle(library, titles, format, directors) {
	for (var j = 0; j < titles.length; j++) {
		var titleHits = filterTitleMatches(await searchBibs(library, titleQuery(titles[j]), {
			searchType: 'title',
			f_FORMAT: 'DVD|BLURAY'
		}), normalizeTitle(titles[j]));
		if (!titleHits.length) {
			continue;
		}
		var groups = {};
		titleHits.forEach(function(b) {
			var f = b.briefInfo.format;
			(groups[f] = groups[f] || []).push(b);
		});
		var best = {};
		Object.keys(groups).forEach(function(f) {
			best[f] = pickBestDisc(groups[f], format, directors);
		});
		return best;
	}
	return {};
}

// Finds the library's copies of the disc, one per format, so a DVD page can
// also mention the Blu-ray and vice versa. The UPC match (the exact disc)
// wins for its format; title matches fill in the others. Both searches always
// run. Returns { found: [{ bib, viaTitle }, ...], error }, with the page's
// format first; error is set if either search failed.
async function findDiscs(library, upc, titles, format, directors) {
	var results = await Promise.all([
		upc ? findDiscByUPC(library, upc, format, directors).then(
			function(bib) { return { bib: bib }; },
			function(err) { return { error: err }; }
		) : { bib: null },
		findDiscsByTitle(library, titles, format, directors).then(
			function(best) { return { best: best }; },
			function(err) { return { best: {}, error: err }; }
		)
	]);
	var byUPC = results[0], byTitle = results[1];

	var byFormat = {};
	Object.keys(byTitle.best).forEach(function(f) {
		byFormat[f] = { bib: byTitle.best[f], viaTitle: true };
	});
	if (byUPC.bib) {
		byFormat[byUPC.bib.briefInfo.format] = { bib: byUPC.bib, viaTitle: false };
	}
	var found = Object.keys(byFormat).sort(function(a, b) {
		return (b === format) - (a === format);
	}).map(function(f) { return byFormat[f]; });
	return { found: found, error: byUPC.error || byTitle.error || null };
}

// Lookup for DVD/Blu-ray pages. Returns { links: [...] } with a link for
// each disc format the library has (the page's format first), shaped like
// doLookup's result, or null if the disc isn't in the catalog.
async function doDiscLookup(info) {
	var library = await getSelectedLibrary();
	var format = info.format === 'BLURAY' ? 'BLURAY' : 'DVD';
	var upc = /^\d{12,13}$/.test(info.upc || '') ? stripLeadingZeros(info.upc) : null;
	var titles = (info.titles || []).filter(function(t) { return normalizeTitle(t); });
	// Directors' surnames, lowercased, for comparing against groupKey
	// (e.g. "oppenheimer�christopher_nolan�video").
	var directors = (info.directors || []).map(function(d) {
		var parts = normalizeTitle(d).split(' ');
		return parts[parts.length - 1];
	}).filter(function(s) { return s && s.length > 2; });

	if (!upc && !titles.length) {
		return null;
	}

	var cacheId = 'disc4:'+format+':'+(upc || 'title:'+normalizeTitle(titles[0]));
	var cached = await getCachedLookup(library.slug, cacheId);
	if (cached) {
		return cached;
	}

	// Only the disc is searched for. A book that shares the movie's title
	// isn't necessarily its source (Robert Stone's novel Dog Soldiers vs.
	// the 2002 werewolf film), and the catalog can't tell the difference.
	var discs = await findDiscs(library, upc, titles, format, directors);

	if (discs.error) {
		console.error('Library Lookup: disc lookup failed for '+(upc ? 'UPC '+upc : '"'+titles[0]+'"')+':', discs.error);
		if (!discs.found.length) {
			// Don't cache: the next page load should retry.
			return { links: [{
				'hrefTitle': null,
				'aLabel': "Couldn't check the "+library.name+" Library right now. Try again later.",
				'searchHref': llSearchURL(library)+encodeURIComponent(upc || titles[0])
			}] };
		}
	}

	var links = discs.found.map(function(d) {
		return {
			'hrefTitle': bibFullTitle(d.bib)+(d.viaTitle ? ' (matched by title; may be a different edition)' : ''),
			'aLabel': labelFor(d.bib, library, DISC_FORMAT_NAMES[d.bib.briefInfo.format] || 'disc'),
			'searchHref': llRecordURL(library, d.bib.id || d.bib.briefInfo.id)
		};
	});

	if (!links.length) {
		return null;
	}
	var data = { links: links };
	// A partial result (one search failed) isn't cached, so a reload retries.
	if (!discs.error) {
		await setCachedLookup(library.slug, cacheId, data);
	}
	return data;
}

// Handles messages sent via chrome.runtime.sendMessage().
chrome.runtime.onMessage.addListener(function(request, sender, sendResponse) {
	if (request.action == 'doLookup') {
		doLookup(request.isbn).then(sendResponse);
		return true; // keep the message channel open for the async response
	}
	if (request.action == 'doDiscLookup') {
		doDiscLookup(request).then(sendResponse);
		return true;
	}
});
