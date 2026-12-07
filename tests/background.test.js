/* Unit tests for ll-background.js and ll-libraries.js: the pure matching
   and labeling functions, the session cache, and the message listener. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackground, replayFetch, plain } = require('./helpers');

const bg = loadBackground();
const SFPL = bg.llResolveLibrary('sfpl');

function bib(briefInfo, availability) {
	return { id: briefInfo.id || 'X', briefInfo, availability: availability || {} };
}

test('toISBN13 converts ISBN-10s and passes ISBN-13s through', () => {
	assert.equal(bg.toISBN13('0590353403'), '9780590353403');
	assert.equal(bg.toISBN13('080442957X'), '9780804429573');
	assert.equal(bg.toISBN13('9798217046959'), '9798217046959');
	assert.equal(bg.toISBN13('12345'), null);
	assert.equal(bg.toISBN13(null), null);
});

test('library list: unknown or missing slugs fall back to SFPL', () => {
	assert.equal(bg.llResolveLibrary('sjpl').name, 'San José');
	assert.equal(bg.llResolveLibrary('no-such-library').slug, 'sfpl');
	assert.equal(bg.llResolveLibrary(undefined).slug, 'sfpl');
});

test('library URLs', () => {
	assert.equal(bg.llApiURL(SFPL),
		'https://gateway.bibliocommons.com/v2/libraries/sfpl/bibs/search?searchType=keyword&query=');
	assert.equal(bg.llApiURL(SFPL, { searchType: 'title', f_FORMAT: 'DVD|BLURAY' }),
		'https://gateway.bibliocommons.com/v2/libraries/sfpl/bibs/search?searchType=title&f_FORMAT=DVD%7CBLURAY&query=');
	assert.equal(bg.llRecordURL(SFPL, 'S93C2015645'), 'https://sfpl.bibliocommons.com/v2/record/S93C2015645');
});

test('normalizeTitle drops case, accents, punctuation and a leading article', () => {
	assert.equal(bg.normalizeTitle('The Godfather, Part II'), 'godfather part ii');
	assert.equal(bg.normalizeTitle('Amélie'), 'amelie');
	assert.equal(bg.normalizeTitle('Crouching Tiger & Hidden Dragon'), 'crouching tiger and hidden dragon');
	assert.equal(bg.normalizeTitle('A Bug\'s Life'), 'bug s life');
	assert.equal(bg.normalizeTitle('Oppenheimer [documentary]'), 'oppenheimer documentary');
});

test('filterTitleMatches: title + subtitle matching the wanted title wins', () => {
	const hits = bg.filterTitleMatches([
		bib({ id: 'a', title: 'The Lord of the Rings', subtitle: 'The Return of the King' }),
		bib({ id: 'b', title: 'The Lord of the Rings', subtitle: '' })
	], bg.normalizeTitle('The Lord of the Rings: The Return of the King'));
	assert.deepEqual(plain(hits.map(b => b.id)), ['a']);
});

test('filterTitleMatches: installments are a different work', () => {
	const hits = bg.filterTitleMatches([
		bib({ id: 'film', title: 'The Godfather', subtitle: '' }),
		bib({ id: 'p3', title: 'The Godfather', subtitle: 'Part III' }),
		bib({ id: 'season', title: 'Breaking Bad', subtitle: 'The Complete First Season' })
	], 'godfather');
	assert.deepEqual(plain(hits.map(b => b.id)), ['film']);
});

test('filterTitleMatches: an original-title or edition subtitle is the same work', () => {
	const hits = bg.filterTitleMatches([
		bib({ id: 'a', title: 'Seven samurai', subtitle: 'Shichinin no samurai' })
	], 'seven samurai');
	assert.deepEqual(plain(hits.map(b => b.id)), ['a']);
});

test('filterTitleMatches: several different subtitles read as a series', () => {
	const hits = bg.filterTitleMatches([
		bib({ id: 'plain', title: 'Planet Earth', subtitle: '' }),
		bib({ id: 'x', title: 'Planet Earth', subtitle: 'From Pole to Pole' }),
		bib({ id: 'y', title: 'Planet Earth', subtitle: 'Mountains' })
	], 'planet earth');
	assert.deepEqual(plain(hits.map(b => b.id)), ['plain']);
});

test('labelFor: available, checked out, on order, in-library use', () => {
	const cases = [
		[{ statusType: 'AVAILABLE', availableCopies: 3, totalCopies: 5 },
			"Hey! It's available at the San Francisco Public Library!"],
		[{ statusType: 'UNAVAILABLE', availableCopies: 0, totalCopies: 4 },
			'Checked out at the San Francisco Public Library. Place a hold to get it next!'],
		[{ statusType: 'ON_ORDER', availableCopies: 0, totalCopies: 5, onOrderCopies: 5 },
			'On order at the San Francisco Public Library. Check again soon!'],
		// Copies circulating, all out, more on order: checked out, not on order.
		[{ statusType: 'UNAVAILABLE', availableCopies: 0, totalCopies: 28, onOrderCopies: 15 },
			'Checked out at the San Francisco Public Library. Place a hold to get it next!'],
		[{ statusType: 'AVAILABLE', availableCopies: 1, totalCopies: 1, libraryUseOnly: true },
			'In-library use only at the San Francisco Public Library.']
	];
	cases.forEach(([availability, label]) => {
		assert.equal(bg.labelFor(bib({ title: 'X' }, availability), SFPL), label);
	});
	assert.equal(bg.labelFor(bib({ title: 'X' }, { statusType: 'AVAILABLE', availableCopies: 1 }), SFPL, 'Blu-ray'),
		'Hey! The Blu-ray is available at the San Francisco Public Library!');
});

test('in-library-use-only copies do not count as available', () => {
	assert.equal(bg.isAvailable(bib({}, { statusType: 'AVAILABLE', availableCopies: 2, libraryUseOnly: true })), false);
	assert.equal(bg.isAvailable(bib({}, { statusType: 'AVAILABLE', availableCopies: 0 })), false);
	assert.equal(bg.isAvailable(bib({}, { statusType: 'AVAILABLE', availableCopies: 2 })), true);
});

test('bibUPCs reads the jacket URL and UPC-length isbns, without leading zeros', () => {
	const upcs = bg.bibUPCs(bib({
		jacket: { small: 'https://secure.syndetics.com/index.aspx?isbn=/SC.GIF&upc=025192046865' },
		isbns: ['0025192046865', '9780590353403', '0590353403']
	}));
	assert.deepEqual(plain(upcs), ['25192046865', '25192046865', '9780590353403']);
});

test('workKey groups a film by its credit, ignoring edition subtitles', () => {
	const plainFilm = bib({ groupKey: 'godfather�francis_ford_coppola�video' });
	const restoration = bib({ groupKey: 'godfather_the_coppola_restoration�francis_ford_coppola�video' });
	const lynch = bib({ groupKey: 'dune�david_lynch�video' });
	const villeneuve = bib({ groupKey: 'dune�denis_villeneuve�video' });
	assert.equal(bg.workKey(plainFilm), bg.workKey(restoration));
	assert.notEqual(bg.workKey(lynch), bg.workKey(villeneuve));
	assert.equal(bg.workCredit(lynch), 'David Lynch');
});

test('matchesDirector compares whole name words', () => {
	const b = bib({ groupKey: 'some_film�kathleen_kennedy�video' });
	assert.equal(bg.matchesDirector(b, ['lee']), false);
	assert.equal(bg.matchesDirector(b, ['kennedy']), true);
});

test('authorMatches: surname plus first name or initial', () => {
	const smith = bib({ authors: ['Smith, Scott'] });
	assert.equal(bg.authorMatches(smith, ['Scott Smith']), true);
	assert.equal(bg.authorMatches(smith, ['Scott Smith Jr.']), true);
	assert.equal(bg.authorMatches(smith, ['John Smith']), false);
	assert.equal(bg.authorMatches(smith, ['Smith']), true);
	assert.equal(bg.authorMatches(bib({ authors: ['Rowling, J. K.'] }), ['J.K. Rowling']), true);
	assert.equal(bg.authorMatches(bib({ authors: ['García Márquez, Gabriel'] }), ['Gabriel Garcia Marquez']), true);
	// No authors listed: fall back to the credit in groupKey.
	assert.equal(bg.authorMatches(bib({ authors: [], groupKey: 'among_the_ruins�karin_breuer�text_eng' }), ['Karin Breuer']), true);
});

test('cache: entries expire after CACHE_TTL_MS', async () => {
	const b = loadBackground();
	b.setNow(1000000);
	await b.setCachedLookup('sfpl', 'A', { x: 1 });
	assert.deepEqual(plain(await b.getCachedLookup('sfpl', 'A')), { x: 1 });
	b.setNow(1000000 + b.CACHE_TTL_MS - 1);
	assert.deepEqual(plain(await b.getCachedLookup('sfpl', 'A')), { x: 1 });
	b.setNow(1000000 + b.CACHE_TTL_MS);
	assert.equal(await b.getCachedLookup('sfpl', 'A'), null);
	assert.equal('isbnCache:sfpl:A' in b.session.data, false, 'expired entry is removed on read');
});

test('cache: entries from before expiry existed are treated as expired', async () => {
	const b = loadBackground();
	b.session.data['isbnCache:sfpl:old'] = { hrefTitle: 'x', aLabel: 'y', searchHref: 'z' };
	assert.equal(await b.getCachedLookup('sfpl', 'old'), null);
});

test('cache: writing sweeps expired entries and leaves other keys alone', async () => {
	const b = loadBackground();
	b.setNow(5000000);
	b.session.data['isbnCache:sfpl:stale'] = { at: 1, data: {} };
	b.session.data['isbnCache:sfpl:fresh'] = { at: 5000000 - 1000, data: {} };
	b.session.data['somethingElse'] = 1;
	await b.setCachedLookup('sfpl', 'new', {});
	assert.deepEqual(Object.keys(b.session.data).sort(),
		['isbnCache:sfpl:fresh', 'isbnCache:sfpl:new', 'somethingElse']);
});

// The timeout turns "never answers" into a failure rather than a hang.
test('the message listener always answers, with null if a lookup throws', { timeout: 2000 }, async () => {
	const b = loadBackground();
	b.chrome.storage.sync.get = async function() { throw new Error('storage broke'); };
	const answer = await new Promise(resolve => {
		const keepOpen = b.listener()({ action: 'doLookup', isbn: '0590353403' }, {}, resolve);
		assert.equal(keepOpen, true);
	});
	assert.equal(answer, null);
	assert.equal(b.errors.length, 1);
});

test('the message listener ignores unknown actions', () => {
	const b = loadBackground();
	assert.equal(b.listener()({ action: 'somethingElse' }, {}, () => {}), undefined);
});

test('a failed request shows a "couldn\'t check" link and is not cached', async () => {
	const b = loadBackground({ fetch: replayFetch({}) });
	const data = await b.doLookup({ isbn: '0590353403' });
	assert.match(data.aLabel, /^Couldn't check the San Francisco Public Library right now/);
	assert.equal(Object.keys(b.session.data).length, 0);

	const disc = await b.doDiscLookup({ titles: ['Dune'], format: 'DVD', directors: [] });
	assert.match(disc.links[0].aLabel, /^Couldn't check/);
	assert.equal(Object.keys(b.session.data).length, 0);
});

// The recorded searches include the author's name, so the catalog already
// leaves out most same-titled books by others. Serve all four "The Ruins"
// together to check the author filter itself.
test('other edition: the author decides among same-titled books', async () => {
	const ruins = [
		['S93C2015645', 'BK', 'A Novel', 'Smith, Scott', 'smith_scott'],
		['S93C5330859', 'BK', '', 'Wynne, Phoebe', 'wynne_phoebe'],
		['S93C5585728', 'BK', '', 'Osman, Mat', 'osman_mat'],
		['S93C7389368', 'BK', 'Poems', 'Ye, Hui', 'ye_hui']
	];
	const bibs = {};
	ruins.forEach(([id, format, subtitle, author, credit]) => {
		bibs[id] = { id, briefInfo: { id, format, title: 'The Ruins', subtitle, authors: [author],
			groupKey: 'ruins�'+credit+'�text_eng' }, availability: { statusType: 'AVAILABLE', availableCopies: 1 } };
	});
	async function fetch(url) {
		// The ISBN search finds nothing; every other search returns all four.
		const json = /query=97/.test(url) ? { entities: { bibs: {} } } : { entities: { bibs } };
		return { ok: true, status: 200, json: async () => json };
	}
	async function lookup(author) {
		const b = loadBackground({ fetch });
		const data = await b.doLookup({ isbn: '0307390276', titles: ['The Ruins'], authors: [author] });
		return data && data.searchHref.split('/').pop();
	}
	assert.equal(await lookup('Scott Smith'), 'S93C2015645');
	assert.equal(await lookup('Phoebe Wynne'), 'S93C5330859');
	assert.equal(await lookup('Hui Ye'), 'S93C7389368');
	assert.equal(await lookup('John Smith'), null);
});
