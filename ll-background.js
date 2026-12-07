/* Code for the background service worker of Library Lookup */

/* global llResolveLibrary, llApiURL, llSearchURL, llRecordURL */
importScripts('ll-libraries.js');

// Separates the parts of BiblioCommons' groupKey ("title<U+FFFD>main
// credit<U+FFFD>video"). The key is shared by all of a film's DVDs and
// Blu-rays but differs between films that share a title, like the 1984 and
// 2021 "Dune"; for books, the credit part is the author.
var GROUP_KEY_SEP = '\uFFFD';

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
// library. Only genuine successes are cached. A browser session can last
// for weeks, so entries also expire after CACHE_TTL_MS: availability
// changes as copies are checked out and returned.
var CACHE_KEY_PREFIX = 'isbnCache:';
var CACHE_TTL_MS = 30 * 60 * 1000;

function isFresh(entry, now) {
	return !!(entry && entry.at && now - entry.at < CACHE_TTL_MS);
}

async function getCachedLookup(slug, id) {
	var key = CACHE_KEY_PREFIX+slug+':'+id;
	var stored = await chrome.storage.session.get(key);
	var entry = stored[key];
	if (isFresh(entry, Date.now())) {
		return entry.data;
	}
	if (entry) {
		await chrome.storage.session.remove(key);
	}
	return null;
}

// Also sweeps out expired entries, so the cache doesn't grow without bound
// over a long browser session. Writes happen only after a network lookup,
// so the sweep is rare.
async function setCachedLookup(slug, id, data) {
	var key = CACHE_KEY_PREFIX+slug+':'+id;
	var now = Date.now();
	var all = await chrome.storage.session.get(null);
	var expired = Object.keys(all).filter(function(k) {
		return k.indexOf(CACHE_KEY_PREFIX) === 0 && !isFresh(all[k], now);
	});
	if (expired.length) {
		await chrome.storage.session.remove(expired);
	}
	await chrome.storage.session.set({ [key]: { at: now, data: data } });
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
	return availability.statusType === 'AVAILABLE' && availability.availableCopies > 0 &&
		!availability.libraryUseOnly;
}

// On order only when no copies have arrived yet. A title can have copies
// on order on top of ones already circulating (more copies of a popular
// film); then it's checked out, not on order, if none are on the shelf.
function isOnOrder(bib) {
	var availability = bib.availability || {};
	if (availability.statusType === 'ON_ORDER') {
		return true;
	}
	return availability.onOrderCopies > 0 && availability.onOrderCopies >= (availability.totalCopies || 0);
}

// Builds the link text for a matched bib. On movie pages, noun names the
// format found ("Blu-ray", "DVD"), which may differ from the Amazon page's;
// book pages pass nothing and get the original wording.
function labelFor(bib, library, noun) {
	var availability = bib.availability || {};
	var where = " at the "+library.name+" Library";
	var subject = noun ? "The "+noun : null;
	if (isOnOrder(bib)) {
		return (subject ? subject+" is on order" : "On order")+where+". Check again soon!";
	}
	// Reference copies can't be borrowed or held, so neither "available"
	// nor "place a hold" fits.
	if (availability.libraryUseOnly) {
		return (subject ? subject+" is for in-library use only" : "In-library use only")+where+".";
	}
	if (isAvailable(bib)) {
		return (subject ? "Hey! "+subject+" is available" : "Hey! It's available")+where+"!";
	}
	return (subject ? subject+" is checked out" : "Checked out")+where+". Place a hold to get it next!";
}

// Cached marker for "the library doesn't have it", so a title that isn't
// in the catalog isn't searched for again on every visit until it expires.
var NOT_FOUND = { notFound: true };

function fromCache(cached) {
	return cached.notFound ? null : cached;
}

/* ---- Other editions of a book ----
   The ISBN search finds only the exact edition on the Amazon page. When the
   library has a different one (the hardcover of a paperback, say), fall back
   to the page's title and author, accepting print editions only. The author
   check matters: SFPL has four different books called "The Ruins". */

var NAME_SUFFIX_RE = /^(jr|sr|ii|iii|iv|phd|md)$/;

// Lowercased, accent- and punctuation-free name words: "Smith, Scott" ->
// ["smith", "scott"].
function nameTokens(name) {
	return String(name || '')
		.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(function(t) { return t && !NAME_SUFFIX_RE.test(t); });
}

// Name words of a bib's authors, or of the main credit in its groupKey
// ("ruins\uFFFDsmith_scott\uFFFDtext_eng") when it lists no authors.
function bibAuthorTokens(bib) {
	var info = bib.briefInfo || {};
	var tokens = [];
	(info.authors || []).forEach(function(a) {
		tokens = tokens.concat(nameTokens(a));
	});
	if (!tokens.length) {
		tokens = nameTokens((String(info.groupKey || '').split(GROUP_KEY_SEP)[1] || '').replace(/_/g, ' '));
	}
	return tokens;
}

// True if one of the page's authors is one of the bib's: same surname, and
// same first name or initial when both have one.
function authorMatches(bib, authors) {
	var have = bibAuthorTokens(bib);
	return authors.some(function(a) {
		var t = nameTokens(a);
		if (!t.length || have.indexOf(t[t.length - 1]) === -1) {
			return false;
		}
		return t.length === 1 || have.indexOf(t[0]) !== -1;
	});
}

// Regular print first, then large print; available copies first.
function pickBestBook(bibs) {
	function score(b) {
		return ((b.briefInfo || {}).format === 'BK' ? 2 : 0) + (isAvailable(b) ? 1 : 0);
	}
	return bibs.slice().sort(function(a, b) { return score(b) - score(a); })[0];
}

// Another print edition of the book by title + author, or null. Tries each
// candidate title in turn. Author filtering comes before title matching, so
// same-titled books by others don't make filterTitleMatches see several
// subtitles and drop the right one.
async function findBookByTitle(library, titles, authors) {
	if (!authors.length) {
		return null;
	}
	for (var i = 0; i < titles.length; i++) {
		var wanted = normalizeTitle(titles[i]);
		if (!wanted) {
			continue;
		}
		// The cleaned name: a suffix like "Jr." can keep the search from
		// finding anything.
		var bibs = await searchBibs(library, titleQuery(titles[i])+' '+nameTokens(authors[0]).join(' '), {
			f_FORMAT: 'BK|LPRINT'
		});
		var hits = filterTitleMatches(bibs.filter(function(b) {
			return authorMatches(b, authors);
		}), wanted);
		if (hits.length) {
			return pickBestBook(hits);
		}
	}
	return null;
}

function stringList(list) {
	return (Array.isArray(list) ? list : []).filter(function(x) {
		return typeof x === 'string' && x.trim();
	});
}

// Lookup for book pages. request carries the ISBN, plus the page's titles
// and authors for the other-edition fallback.
async function doLookup(request) {
	var isbn = request.isbn;
	var titles = stringList(request.titles);
	var authors = stringList(request.authors);
	var library = await getSelectedLibrary();
	var isbn13 = toISBN13(isbn);
	var queryISBN = isbn13 || isbn;

	var cached = await getCachedLookup(library.slug, queryISBN);
	if (cached) {
		return fromCache(cached);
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

		var otherEdition = false;
		if (!bib) {
			bib = await findBookByTitle(library, titles, authors);
			otherEdition = !!bib;
		}
		if (!bib) {
			await setCachedLookup(library.slug, queryISBN, NOT_FOUND);
			return null;
		}

		if (otherEdition) {
			// The ISBN search would find nothing, so link to the record.
			data.hrefTitle = bibFullTitle(bib)+' (a different edition from this one; matched by title and author)';
			data.searchHref = llRecordURL(library, bib.id || bib.briefInfo.id);
		} else {
			data.hrefTitle = bib.briefInfo.title;
		}
		data.aLabel = labelFor(bib, library, bib.briefInfo.format === 'LPRINT' ? 'large-print edition' : null);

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
		.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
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

// Which film a title-matched bib is. Only ever compared among bibs that
// filterTitleMatches already found to share the wanted title, so the
// credit is what's left to tell them apart. The title part of the key
// isn't used: it includes the subtitle, which would split an edition like
// "The Godfather" / "The Coppola Restoration" off from the film itself.
function workKey(bib) {
	var info = bib.briefInfo || {};
	var parts = (info.groupKey || '').toLowerCase().split(GROUP_KEY_SEP);
	return parts[1] || parts[0] || 'id:'+(bib.id || info.id);
}

// The work's main credit (usually the director) from its groupKey, for
// telling same-titled films apart in link text: "David Lynch".
function workCredit(bib) {
	var parts = ((bib.briefInfo || {}).groupKey || '').split(GROUP_KEY_SEP);
	var credit = (parts[1] || '').replace(/_/g, ' ').trim();
	if (!credit) {
		return (bib.briefInfo || {}).publicationDate || '';
	}
	return credit.replace(/\b[a-z]/g, function(c) { return c.toUpperCase(); });
}

function matchesDirector(bib, directors) {
	var parts = ((bib.briefInfo || {}).groupKey || '').toLowerCase().split(GROUP_KEY_SEP);
	var credit = parts.length > 1 ? parts[1].split('_') : [];
	return directors.some(function(d) { return credit.indexOf(d) !== -1; });
}

// Picks the best of several copies of one work: same format as the Amazon
// page first, then whatever is available right now.
function pickBestDisc(bibs, format) {
	function score(b) {
		var s = 0;
		if ((b.briefInfo || {}).format === format) {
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
async function findDiscByUPC(library, upc, format) {
	var forms = [upc.padStart(12, '0'), upc.padStart(13, '0')]
		.filter(function(f, i, all) { return all.indexOf(f) === i; });
	for (var i = 0; i < forms.length; i++) {
		var hits = (await searchBibs(library, forms[i])).filter(function(b) {
			return bibUPCs(b).indexOf(upc) !== -1;
		});
		if (hits.length) {
			return pickBestDisc(hits, format);
		}
	}
	return null;
}

// Discs with the exact title: { hits: [bib, ...], title }, where title is
// the candidate that matched. Tries each candidate title in turn and stops
// at the first that matches anything.
async function findDiscsByTitle(library, titles) {
	for (var j = 0; j < titles.length; j++) {
		var hits = filterTitleMatches(await searchBibs(library, titleQuery(titles[j]), {
			searchType: 'title',
			f_FORMAT: 'DVD|BLURAY'
		}), normalizeTitle(titles[j]));
		if (hits.length) {
			return { hits: hits, title: titles[j] };
		}
	}
	return { hits: [], title: null };
}

// Finds the library's copies of the disc, one per format, so a DVD page can
// also mention the Blu-ray and vice versa. Both searches always run.
//
// Title matches can be several different films ("Dune" 1984 and 2021), so
// they're narrowed to one work: the UPC match's, if there is one, else the
// one whose credit names the page's director. If that still leaves more
// than one work, this doesn't guess (a guess would flip with the copies'
// availability); it returns them all as works, for doDiscLookup to list.
//
// Returns { found: [{ bib, viaTitle }, ...], works, title, error }: found
// has one disc per format, the page's format first; works is null or an
// array of same-titled works (each an array of bibs); error is set if
// either search failed.
async function findDiscs(library, upc, titles, format, directors) {
	var results = await Promise.all([
		upc ? findDiscByUPC(library, upc, format).then(
			function(bib) { return { bib: bib }; },
			function(err) { return { error: err }; }
		) : { bib: null },
		findDiscsByTitle(library, titles).then(
			function(r) { return r; },
			function(err) { return { hits: [], title: null, error: err }; }
		)
	]);
	var byUPC = results[0], byTitle = results[1];
	var error = byUPC.error || byTitle.error || null;

	var hits = byTitle.hits;
	if (byUPC.bib) {
		var upcWork = workKey(byUPC.bib);
		hits = hits.filter(function(b) { return workKey(b) === upcWork; });
	} else {
		var byDirector = hits.filter(function(b) { return matchesDirector(b, directors); });
		if (byDirector.length) {
			hits = byDirector;
		}
	}

	var works = {}, order = [];
	hits.forEach(function(b) {
		var k = workKey(b);
		if (!works[k]) {
			works[k] = [];
			order.push(k);
		}
		works[k].push(b);
	});
	if (order.length > 1) {
		return {
			found: [],
			works: order.map(function(k) { return works[k]; }),
			title: byTitle.title,
			error: error
		};
	}

	var byFormat = {};
	hits.forEach(function(b) {
		var f = b.briefInfo.format;
		(byFormat[f] = byFormat[f] || []).push(b);
	});
	Object.keys(byFormat).forEach(function(f) {
		byFormat[f] = { bib: pickBestDisc(byFormat[f], format), viaTitle: true };
	});
	if (byUPC.bib) {
		byFormat[byUPC.bib.briefInfo.format] = { bib: byUPC.bib, viaTitle: false };
	}
	var found = Object.keys(byFormat).sort(function(a, b) {
		return (b === format) - (a === format);
	}).map(function(f) { return byFormat[f]; });
	return { found: found, works: null, title: byTitle.title, error: error };
}

// At most this many same-titled films get a link each; more than that gets
// one link to the library's search results instead.
var MAX_WORK_LINKS = 3;

// Links for a title shared by several films: one per film (its best disc,
// named with its credit), or a single search link if there are too many.
function ambiguousTitleLinks(library, works, title, format) {
	if (works.length > MAX_WORK_LINKS) {
		return [{
			'hrefTitle': null,
			'aLabel': 'The '+library.name+' Library has '+works.length+' different movies called “'+title+'”. See them all.',
			'searchHref': llSearchURL(library)+encodeURIComponent(titleQuery(title))+'&searchType=title&f_FORMAT=DVD%7CBLURAY'
		}];
	}
	return works.map(function(bibs) {
		var bib = pickBestDisc(bibs, format);
		var credit = workCredit(bib);
		var noun = (DISC_FORMAT_NAMES[bib.briefInfo.format] || 'disc')+' of “'+bib.briefInfo.title+'”'+(credit ? ' ('+credit+')' : '');
		return {
			'hrefTitle': bibFullTitle(bib)+' (one of '+works.length+' movies with this title; matched by title)',
			'aLabel': labelFor(bib, library, noun),
			'searchHref': llRecordURL(library, bib.id || bib.briefInfo.id)
		};
	});
}

// Lookup for DVD/Blu-ray pages. Returns { links: [...] } with a link for
// each disc format the library has (the page's format first), shaped like
// doLookup's result, or null if the disc isn't in the catalog. If the title
// belongs to several films and the page doesn't say which, there's a link
// per film instead.
async function doDiscLookup(info) {
	var library = await getSelectedLibrary();
	var format = info.format === 'BLURAY' ? 'BLURAY' : 'DVD';
	var upc = /^\d{12,13}$/.test(info.upc || '') ? stripLeadingZeros(info.upc) : null;
	var titles = (info.titles || []).filter(function(t) { return normalizeTitle(t); });
	// Directors' surnames, lowercased, for comparing against the credit in
	// groupKey (e.g. "oppenheimer<U+FFFD>christopher_nolan<U+FFFD>video").
	var directors = (info.directors || []).map(function(d) {
		var parts = normalizeTitle(d).split(' ');
		return parts[parts.length - 1];
	}).filter(function(s) { return s && s.length > 2; });

	if (!upc && !titles.length) {
		return null;
	}

	// The directors decide which of several same-titled films is meant, so
	// they're part of the key: the 1984 and 2021 "Dune" must not share an
	// entry.
	var cacheId = 'disc5:'+format+':'+(upc || '')+':title:'+normalizeTitle(titles[0] || '')+
		':dir:'+directors.slice().sort().join(',');
	var cached = await getCachedLookup(library.slug, cacheId);
	if (cached) {
		return fromCache(cached);
	}

	// Only the disc is searched for. A book that shares the movie's title
	// isn't necessarily its source (Robert Stone's novel Dog Soldiers vs.
	// the 2002 werewolf film), and the catalog can't tell the difference.
	var discs = await findDiscs(library, upc, titles, format, directors);

	if (discs.error) {
		console.error('Library Lookup: disc lookup failed for '+(upc ? 'UPC '+upc : '"'+titles[0]+'"')+':', discs.error);
		if (!discs.found.length && !discs.works) {
			// Don't cache: the next page load should retry.
			return { links: [{
				'hrefTitle': null,
				'aLabel': "Couldn't check the "+library.name+" Library right now. Try again later.",
				'searchHref': llSearchURL(library)+encodeURIComponent(upc || titles[0])
			}] };
		}
	}

	var links = discs.works ? ambiguousTitleLinks(library, discs.works, discs.title, format) :
		discs.found.map(function(d) {
			return {
				'hrefTitle': bibFullTitle(d.bib)+(d.viaTitle ? ' (matched by title; may be a different edition)' : ''),
				'aLabel': labelFor(d.bib, library, DISC_FORMAT_NAMES[d.bib.briefInfo.format] || 'disc'),
				'searchHref': llRecordURL(library, d.bib.id || d.bib.briefInfo.id)
			};
		});

	if (!links.length) {
		// Only cache "not found" when both searches succeeded.
		if (!discs.error) {
			await setCachedLookup(library.slug, cacheId, NOT_FOUND);
		}
		return null;
	}
	var data = { links: links };
	// A partial result (one search failed) isn't cached, so a reload retries.
	if (!discs.error) {
		await setCachedLookup(library.slug, cacheId, data);
	}
	return data;
}

// Always answers, even if a lookup throws somewhere its own error handling
// doesn't cover (storage, an unexpected bib shape), so the content script
// isn't left with a closed message port.
function respond(promise, sendResponse, what) {
	promise.then(sendResponse, function(err) {
		console.error('Library Lookup: '+what+' failed:', err);
		sendResponse(null);
	});
	return true; // keep the message channel open for the async response
}

// Handles messages sent via chrome.runtime.sendMessage().
chrome.runtime.onMessage.addListener(function(request, sender, sendResponse) {
	if (request.action === 'doLookup') {
		return respond(doLookup(request), sendResponse, 'lookup');
	}
	if (request.action === 'doDiscLookup') {
		return respond(doDiscLookup(request), sendResponse, 'disc lookup');
	}
});
