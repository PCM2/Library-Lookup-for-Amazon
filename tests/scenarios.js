/* Lookups run against the recorded SFPL catalog responses in
   fixtures/sfpl.json. record-fixtures.js runs these same requests against
   the live catalog to (re)record them; lookups.test.js checks the results.
   Each is { kind: 'book' | 'disc', request } where request is the message
   the content script would send. */

module.exports = {
	// Book in the catalog in the edition the Amazon page is for.
	'book: exact edition': { kind: 'book', request: {
		isbn: '0590353403', titles: ["Harry Potter and the Sorcerer's Stone"], authors: ['J.K. Rowling']
	} },
	// Amazon's page is the Vintage paperback; SFPL has the Knopf hardcover,
	// and three other books called "The Ruins" by other authors.
	'book: other edition by title and author': { kind: 'book', request: {
		isbn: '0307390276', titles: ['The Ruins'], authors: ['Scott Smith']
	} },
	'book: other edition, subtitle and name suffix': { kind: 'book', request: {
		isbn: '0307390276', titles: ['The Ruins: A Novel', 'The Ruins'], authors: ['Scott Smith Jr.']
	} },
	'book: same title, different author': { kind: 'book', request: {
		isbn: '0307390276', titles: ['The Ruins'], authors: ['John Smith']
	} },
	'book: same title, no author on page': { kind: 'book', request: {
		isbn: '0307390276', titles: ['The Ruins'], authors: []
	} },
	'book: not in catalog': { kind: 'book', request: {
		isbn: '9780000000002', titles: ['Zzqx Nonexistent Book'], authors: ['Nobody Atall']
	} },

	// Two films called "Dune" (Lynch 1984, Villeneuve 2021), each on DVD and
	// Blu-ray, all titled plain "Dune".
	'disc: Dune, no director': { kind: 'disc', request: {
		upc: null, titles: ['Dune'], format: 'BLURAY', directors: []
	} },
	'disc: Dune, David Lynch': { kind: 'disc', request: {
		upc: null, titles: ['Dune'], format: 'BLURAY', directors: ['David Lynch']
	} },
	'disc: Dune, Denis Villeneuve': { kind: 'disc', request: {
		upc: null, titles: ['Dune'], format: 'DVD', directors: ['Denis Villeneuve']
	} },
	'disc: Dune, UPC of the Lynch Blu-ray': { kind: 'disc', request: {
		upc: '025192046865', titles: ['Dune'], format: 'BLURAY', directors: []
	} },
	// Sequels are cataloged as "The Godfather" with subtitle "Part II" etc.
	'disc: The Godfather': { kind: 'disc', request: {
		upc: null, titles: ['The Godfather'], format: 'DVD', directors: ['Francis Ford Coppola']
	} },
	'disc: Oppenheimer': { kind: 'disc', request: {
		upc: null, titles: ['Oppenheimer'], format: 'BLURAY', directors: []
	} },
	'disc: not in catalog': { kind: 'disc', request: {
		upc: null, titles: ['Zzqx Nonexistent Film'], format: 'DVD', directors: []
	} }
};
