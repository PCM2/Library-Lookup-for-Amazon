/* End-to-end lookups (scenarios.js) against recorded SFPL catalog
   responses (fixtures/sfpl.json). Availability in the recording is frozen,
   so the expected labels are stable; re-recording may change them. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackground, replayFetch, loadFixtures, plain } = require('./helpers');
const scenarios = require('./scenarios');

const RECORD = 'https://sfpl.bibliocommons.com/v2/record/';

// Runs one scenario in a fresh worker and returns its links (an array, empty
// for "not found") along with the worker and the fetch it used.
async function run(name) {
	const fetch = replayFetch(loadFixtures());
	const bg = loadBackground({ fetch });
	const s = scenarios[name];
	assert.ok(s, 'no scenario named '+name);
	const result = s.kind === 'book' ? await bg.doLookup(s.request) : await bg.doDiscLookup(s.request);
	assert.deepEqual(fetch.misses, [], 'request with no recording; run tests/record-fixtures.js');
	assert.deepEqual(bg.errors, []);
	const links = result ? (result.links || [result]) : [];
	return { links: plain(links), bg, fetch };
}

function records(links) {
	return links.map(l => l.searchHref.replace(RECORD, ''));
}

test('every scenario has an assertion below', () => {
	const tested = new Set(TESTED);
	Object.keys(scenarios).forEach(name => assert.ok(tested.has(name), name+' is never checked'));
});

const TESTED = [];
function scenario(name, fn) {
	TESTED.push(name);
	test(name, fn);
}

scenario('book: exact edition', async () => {
	const { links } = await run('book: exact edition');
	assert.equal(links.length, 1);
	assert.equal(links[0].aLabel, "Hey! It's available at the San Francisco Public Library!");
	assert.equal(links[0].hrefTitle, "Harry Potter and the Sorcerer's Stone");
	// The exact edition links to an ISBN search, as it always has.
	assert.equal(links[0].searchHref, 'https://sfpl.bibliocommons.com/v2/search?query=9780590353403');
});

scenario('book: other edition by title and author', async () => {
	const { links } = await run('book: other edition by title and author');
	assert.deepEqual(records(links), ['S93C2015645']); // the Knopf hardcover, not the large print
	assert.equal(links[0].aLabel, "Hey! It's available at the San Francisco Public Library!");
	assert.match(links[0].hrefTitle, /^The Ruins: A Novel \(a different edition/);
});

scenario('book: other edition, subtitle and name suffix', async () => {
	const { links } = await run('book: other edition, subtitle and name suffix');
	assert.deepEqual(records(links), ['S93C2015645']);
});

scenario('book: same title, different author', async () => {
	const { links } = await run('book: same title, different author');
	assert.deepEqual(links, []);
});

scenario('book: same title, no author on page', async () => {
	const { links } = await run('book: same title, no author on page');
	assert.deepEqual(links, []);
});

scenario('book: not in catalog', async () => {
	const { links, bg, fetch } = await run('book: not in catalog');
	assert.deepEqual(links, []);
	// "Not found" is cached: a second visit makes no requests.
	const before = Object.keys(loadFixtures()).length;
	assert.equal(await bg.doLookup(scenarios['book: not in catalog'].request), null);
	assert.deepEqual(fetch.misses, []);
	assert.ok(before > 0);
});

scenario('disc: Dune, no director', async () => {
	// Two films, and nothing on the page says which: list both, by director.
	const { links } = await run('disc: Dune, no director');
	assert.deepEqual(records(links).sort(), ['S93C3445881', 'S93C5109299']);
	assert.ok(links.some(l => /“Dune” \(David Lynch\)/.test(l.aLabel)));
	assert.ok(links.some(l => /“Dune” \(Denis Villeneuve\)/.test(l.aLabel)));
});

scenario('disc: Dune, David Lynch', async () => {
	const { links } = await run('disc: Dune, David Lynch');
	assert.deepEqual(records(links), ['S93C3445881', 'S93C2354711']); // Blu-ray (the page's format) first, then DVD
	assert.equal(links[0].aLabel, 'The Blu-ray is checked out at the San Francisco Public Library. Place a hold to get it next!');
	assert.equal(links[1].aLabel, 'Hey! The DVD is available at the San Francisco Public Library!');
});

scenario('disc: Dune, Denis Villeneuve', async () => {
	const { links } = await run('disc: Dune, Denis Villeneuve');
	assert.deepEqual(records(links), ['S93C5110312', 'S93C5109299']); // DVD first
	// More Blu-rays are on order, but copies already circulate: checked out.
	assert.match(links[1].aLabel, /^The Blu-ray is checked out/);
});

scenario('disc: Dune, UPC of the Lynch Blu-ray', async () => {
	// The UPC identifies the film, so no director is needed.
	const { links } = await run('disc: Dune, UPC of the Lynch Blu-ray');
	assert.deepEqual(records(links), ['S93C3445881', 'S93C2354711']);
	assert.doesNotMatch(links[0].hrefTitle, /matched by title/);
	assert.match(links[1].hrefTitle, /matched by title/);
});

scenario('disc: The Godfather', async () => {
	// "The Godfather" and "The Godfather: The Coppola Restoration" are one
	// film; Part II, Part III and Coda are not.
	const { links } = await run('disc: The Godfather');
	assert.equal(links.length, 1);
	assert.match(records(links)[0], /^S93C(5240537|6816275)$/);
	assert.match(links[0].aLabel, /^Hey! The Blu-ray is available/);
});

scenario('disc: Oppenheimer', async () => {
	const { links } = await run('disc: Oppenheimer');
	assert.equal(links.length, 2);
	assert.match(links[0].aLabel, /^Hey! The Blu-ray/);
	assert.match(links[1].aLabel, /^Hey! The DVD/);
});

scenario('disc: not in catalog', async () => {
	const { links } = await run('disc: not in catalog');
	assert.deepEqual(links, []);
});
