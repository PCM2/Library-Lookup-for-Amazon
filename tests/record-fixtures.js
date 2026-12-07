/* Re-records fixtures/sfpl.json from the live SFPL catalog by running every
   lookup in scenarios.js with a real fetch. Run it only when a scenario is
   added or changed, then review the diff: availability in the recording is
   frozen, so lookups.test.js may need updating to match.

     node tests/record-fixtures.js

   Only the fields the extension reads are kept, to keep the file small. */

const fs = require('fs');
const { loadBackground, FIXTURES } = require('./helpers');
const scenarios = require('./scenarios');

const BRIEF_FIELDS = ['id', 'metadataId', 'title', 'subtitle', 'format', 'authors', 'groupKey', 'isbns', 'jacket', 'publicationDate'];
const AVAILABILITY_FIELDS = ['statusType', 'availableCopies', 'totalCopies', 'onOrderCopies', 'heldCopies', 'libraryUseOnly'];

function pick(obj, fields) {
	const out = {};
	fields.forEach(function(f) {
		if (obj && obj[f] !== undefined) {
			out[f] = obj[f];
		}
	});
	return out;
}

function trim(json) {
	const bibs = {};
	Object.keys((json.entities && json.entities.bibs) || {}).forEach(function(id) {
		const bib = json.entities.bibs[id];
		const brief = pick(bib.briefInfo, BRIEF_FIELDS);
		if (brief.jacket) {
			brief.jacket = pick(brief.jacket, ['small', 'medium', 'large']);
		}
		bibs[id] = { id: bib.id, briefInfo: brief, availability: pick(bib.availability, AVAILABILITY_FIELDS) };
	});
	return { entities: { bibs } };
}

async function main() {
	const responses = {};
	async function recordingFetch(url) {
		const res = await fetch(url);
		if (!res.ok) {
			throw new Error(url+' -> '+res.status);
		}
		const json = trim(await res.json());
		responses[url] = json;
		return { ok: true, status: 200, json: async function() { return json; } };
	}

	for (const name of Object.keys(scenarios)) {
		// A fresh worker per scenario, so nothing is served from the cache.
		const bg = loadBackground({ fetch: recordingFetch });
		const s = scenarios[name];
		const result = s.kind === 'book' ? await bg.doLookup(s.request) : await bg.doDiscLookup(s.request);
		if (bg.errors.length) {
			throw new Error(name+': '+bg.errors[0].join(' '));
		}
		console.log(name+': '+(result ? (result.links || [result]).map(function(l) { return l.aLabel; }).join(' / ') : 'nothing'));
	}

	const sorted = {};
	Object.keys(responses).sort().forEach(function(k) { sorted[k] = responses[k]; });
	fs.writeFileSync(FIXTURES, JSON.stringify({
		recorded: new Date().toISOString().slice(0, 10),
		library: 'sfpl',
		responses: sorted
	}, null, '\t')+'\n');
	console.log('Wrote '+Object.keys(sorted).length+' responses to '+FIXTURES);
}

main().catch(function(err) {
	console.error(err);
	process.exitCode = 1;
});
