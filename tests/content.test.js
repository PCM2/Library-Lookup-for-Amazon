/* Tests for librarylookup.js, the content script: reading ISBNs, disc
   details, titles and authors off a (fake) Amazon page, what it sends to
   the service worker, and the links it inserts. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadContentScript, plain } = require('./helpers');

const cs = loadContentScript();

test('digitsFromLabel keeps ISBN-length digit runs only', () => {
	assert.equal(cs.digitsFromLabel(' ‏ : ‎ 979-8217046959'), '9798217046959');
	assert.equal(cs.digitsFromLabel(' : 080442957x'), '080442957X');
	assert.equal(cs.digitsFromLabel(' : 12345'), null);
});

test('cleanDiscTitle strips formats, editions and packaging', () => {
	const cases = {
		'The Princess Bride 30th Anniversary Edition DVD': 'The Princess Bride',
		'Dune [Blu-ray]': 'Dune',
		"A Hard Day's Night (The Criterion Collection) [Blu-ray]": "A Hard Day's Night",
		'Oppenheimer (4K Ultra HD + Blu-ray + Digital)': 'Oppenheimer',
		'The Office: The Complete Series - DVD': 'The Office: The Complete Series',
		"Blade Runner Director's Cut": 'Blade Runner',
		'Alien 2-Disc Special Edition Steelbook': 'Alien',
		'HD: The Movie': 'HD: The Movie'
	};
	Object.keys(cases).forEach(title => assert.equal(cs.cleanDiscTitle(title), cases[title], title));
});

test('book page: ISBN from the URL, with title and authors', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/Ruins-Scott-Smith/dp/0307390276/',
		title: ' The Ruins: A Novel (Vintage Contemporaries) ',
		byline: '\n Scott Smith (Author) \n Format: Paperback'
	});
	assert.deepEqual(page.messages, [{
		action: 'doLookup', isbn: '0307390276',
		titles: ['The Ruins: A Novel', 'The Ruins'], authors: ['Scott Smith']
	}]);
});

test('book page: only "(Author)" credits count as authors', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/dp/0062916475',
		title: 'Good Omens',
		byline: 'by Neil Gaiman (Author), Terry Pratchett (Author), Martin Jarvis (Narrator)'
	});
	assert.deepEqual(page.messages[0].authors, ['Neil Gaiman', 'Terry Pratchett']);
});

test('book page: Kindle edition falls back to the print swatch ISBN', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/Ruins-Scott-Smith-ebook/dp/B000OVLIDO/',
		title: 'The Ruins',
		byline: 'Scott Smith (Author)',
		swatchHrefs: ['/Ruins-Scott-Smith-ebook/dp/B000OVLIDO', '/Ruins-Scott-Smith/dp/0307390276/ref=tmm_pap']
	});
	assert.equal(page.messages[0].isbn, '0307390276');
});

test('book page: falls back to the ISBN-13 in the product details', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/Some-Book/dp/B0DEADBEEF',
		title: 'Some Book',
		byline: 'A Writer (Author)',
		details: [['ISBN-10', '1234567890'], ['ISBN-13', '979-8217046959']]
	});
	assert.equal(page.messages[0].isbn, '9798217046959');
});

test('a page with no ISBN and no disc sends nothing', () => {
	const page = loadContentScript({ url: 'https://www.amazon.com/Toaster/dp/B0TOASTER1', title: 'Toaster', byline: 'Brand: Acme' });
	assert.deepEqual(page.messages, []);
});

test('disc page: UPC, cleaned titles, format and directors', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/Office-Complete-Blu-ray/dp/B0OFFICE12',
		title: 'The Office: The Complete Series [Blu-ray]',
		byline: 'Steve Carell (Actor) Format: Blu-ray',
		details: [['Media Format', 'Blu-ray'], ['Item model number', '191329253045'], ['Director', 'Greg Daniels, Ken Kwapis']]
	});
	assert.deepEqual(page.messages, [{
		action: 'doDiscLookup',
		upc: '191329253045',
		titles: ['The Office: The Complete Series', 'The Office'],
		format: 'BLURAY',
		directors: ['Greg Daniels', 'Ken Kwapis']
	}]);
});

test('disc page: directors from the byline', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/dp/B0OPPENHEI',
		title: 'Oppenheimer [Blu-ray]',
		byline: 'Cillian Murphy (Actor), Emily Blunt (Actor), Christopher Nolan (Director) Format: Blu-ray'
	});
	assert.deepEqual(page.messages[0].directors, ['Christopher Nolan']);
});

test('disc page: a catalog number is not a UPC, and 4K counts as Blu-ray', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/dp/B0CRITERION',
		title: 'Seven Samurai (The Criterion Collection) [4K UHD]',
		details: [['Media Format', '4K'], ['Item model number', 'CTIN1877']]
	});
	assert.equal(page.messages[0].upc, null);
	assert.equal(page.messages[0].format, 'BLURAY');
	assert.deepEqual(page.messages[0].titles, ['Seven Samurai']);
});

test('disc page: the byline format counts when the details row does not say', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/dp/B0LOTRBOX1',
		title: 'The Lord of the Rings Trilogy',
		byline: 'Format: DVD',
		details: [['Media Format', "Collector's Edition"]]
	});
	assert.equal(page.messages[0].action, 'doDiscLookup');
	assert.equal(page.messages[0].format, 'DVD');
});

test('disc page is checked before the ISBN, even with a digit-only ASIN', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/Good-Bad-Ugly/dp/0792846486',
		title: 'The Good, the Bad and the Ugly [DVD]',
		byline: 'Format: DVD',
		details: [['Media Format', 'DVD']],
		swatchHrefs: ['/Good-Bad-Ugly-Paperback/dp/0140055851']
	});
	assert.equal(page.messages.length, 1);
	assert.equal(page.messages[0].action, 'doDiscLookup');
});

test('DVD-ROM software is not a disc', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/dp/B0SOFTWARE',
		title: 'Encyclopedia 2004',
		details: [['Media Format', 'DVD-ROM']]
	});
	assert.deepEqual(page.messages, []);
});

test('inserted links: one per result, text only, opening in a new tab', () => {
	const page = loadContentScript({
		url: 'https://www.amazon.com/dp/B0DUNEDUNE',
		title: 'Dune [Blu-ray]',
		byline: 'Format: Blu-ray'
	});
	page.reply({ links: [
		{ aLabel: '<b>The Blu-ray</b> is available', searchHref: 'https://sfpl.bibliocommons.com/v2/record/A', hrefTitle: 'Dune' },
		{ aLabel: 'The DVD is checked out', searchHref: 'https://sfpl.bibliocommons.com/v2/record/B', hrefTitle: null }
	] });
	assert.deepEqual(plain(page.links()), [
		{ text: '<b>The Blu-ray</b> is available', href: 'https://sfpl.bibliocommons.com/v2/record/A', title: 'Dune', target: '_blank' },
		{ text: 'The DVD is checked out', href: 'https://sfpl.bibliocommons.com/v2/record/B', target: '_blank' }
	]);
});

test('no answer or a failed delivery inserts nothing', () => {
	const page = loadContentScript({ url: 'https://www.amazon.com/dp/0590353403', title: 'X', byline: 'Y (Author)' });
	page.reply(null);
	page.chrome.runtime.lastError = { message: 'The message port closed before a response was received.' };
	page.reply({ aLabel: 'should not appear', searchHref: 'https://example.com/' });
	assert.deepEqual(page.links(), []);
});

test('a tab left open across an extension update does not throw', () => {
	assert.doesNotThrow(() => {
		const page = loadContentScript();
		page.chrome.runtime.sendMessage = () => { throw new Error('Extension context invalidated.'); };
		page.lookup({ action: 'doLookup', isbn: '0590353403' }, () => {});
	});
});
