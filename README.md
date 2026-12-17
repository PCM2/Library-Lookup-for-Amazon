Long story short, I cooked up a cute little Chrome extension where, whenever you're browsing a book listing on Amazon.com, it will automatically look up that book's ISBN and let you know if it's available at your local public library. Thinking of buying a book, DVD, or Blu-Ray? Maybe you can save some money (and support your community) by picking up a copy at the library instead.

The extension notifies you with a link right underneath the author's name, like so:

![Screenshot illusration of Library Lookup for SFPL](https://github.com/PCM2/Library-Lookup-for-Amazon/blob/main/LibraryLookup-SF.png)

The extension is confirmed to work on Microsoft Edge, and it will probably work on any other Chromium-based browser, too. You can [install it from the Chrome Web Store here](https://chromewebstore.google.com/detail/library-lookup-for-amazon/pamchhengjpajoahfigloobiagiabjjc).

Note that because the book lookup portion of the plugin is keyed off ISBN, it doesn't always register on every product page at Amazon. For example, if you're looking at the Kindle page, it might not find anything at all. You might also need to play around, switching between the paperback and hardcover versions of the book.

### Movies and TV on DVD and Blu-ray

As of version 0.6.0, the extension also provides beta support for Amazon's DVD, Blu-ray, and 4K disc listings. Discs don't have ISBNs, so it uses the disc's UPC instead, which Amazon often lists as the "Item model number" under Product Details. That finds the exact disc in the library's catalog. Some listings don't show a UPC (many older and boutique releases put a catalog number there instead), and sometimes the library owns a different edition. In those cases the extension falls back to searching the library's DVDs and Blu-rays for an exact title match. The link always says which format the library has (e.g. "The DVD is available"). For a title match, hovering over the link notes that it may be a different edition. The link opens the matching record in the library's catalog. If the library has both the DVD and the Blu-ray, both are listed, with the format you're looking at first.

### Choosing your library

By default, the extension checks San Francisco Public Library. To use a different one, right-click the extension's icon and choose "Options" (or find it via `chrome://extensions` → Library Lookup for Amazon → Details → Extension options), then pick your library from the dropdown. Your choice is saved automatically and synced across any Chrome you're signed into.

Currently supported (all run on the BiblioCommons catalog platform):

- San Francisco Public Library
- Alameda County Library
- Contra Costa County Library
- Hayward Public Library
- Livermore Public Library
- Marin County Free Library
- Napa County Library
- Oakland Public Library
- Palo Alto City Library
- Pleasanton Public Library
- San José Public Library
- San Mateo County Libraries
- Santa Clara County Library
- Sonoma County Library

Don't see your library? It needs to run on BiblioCommons for this extension to work with it — let me know if there's one you'd like added.

### Tech Notes
The current version is much improved from previous ones. For one thing, in keeping with the Chrome Extension Manifest v3 format, it no longer uses a Background Page, so it's no longer running all the time in the background. I've also switched it from using the legacy SFPL online catalog to the new catalog based on Bibliocommons. An additional prompt has also been added that suggests you reserve a copy of a book when all available copies are currently checked out. There's now also better error handling for when the extension can't reach Bibliocommons for some reason.

The list of supported libraries lives in `ll-libraries.js`, shared between the background service worker and the options page; your selected library is persisted via `chrome.storage.sync`.

Amazon occasionally changes its product page UI, which can break how this extension works. If you think you've spotted such an instance, let me know.

### Running the tests
The tests use Node's built-in test runner (Node 18 or later), with no packages to install:

```
node --test tests/
```

They load the extension's scripts with a fake `chrome` API and a fake Amazon page, and run lookups against SFPL catalog responses recorded in `tests/fixtures/sfpl.json`, so they don't touch the network. After adding or changing a lookup in `tests/scenarios.js`, re-record the responses with `node tests/record-fixtures.js` and review the diff: availability in the recording is frozen, so expected labels may need updating.

To lint, run `jshint .` (settings are in `.jshintrc`, with Node settings for the tests in `tests/.jshintrc`).

### Changelog

**0.6.2** (2026-12-17)
- When the library doesn't have the edition on the Amazon page, the extension now looks for another edition of the book by title and author, such as the hardcover of an Amazon paperback, and says when the link is to a different edition.
- Movies that share a title are no longer mixed up. The extension picks the film by its UPC or director. When Amazon names neither, as on some *Dune* pages (David Lynch's 1984 film and Denis Villeneuve's 2021 film), it lists each film with its director instead of choosing one at random. Editions of the same film, such as *The Godfather* and its "Coppola Restoration", are treated as one film.
- Availability is rechecked after 30 minutes instead of being kept until the browser is restarted, and titles the library doesn't have are also remembered for 30 minutes rather than searched for on every visit.
- More accurate status labels: "On order" only when no copies have arrived yet, and a separate label for copies that are for in-library use only.
- The extension now runs only on Amazon product pages, not the cart, checkout or other pages, and requires Chrome 102 or later.
- Fixes: "2-Disc" is removed from movie titles before searching; lookups that fail no longer leave the page waiting; the options page no longer shows a blank menu if the saved library was removed from the list.
- Adds automated tests and JSHint settings (see "Running the tests").

**0.6.1** (2026-12-02)
- Disc pages no longer show a link to a book with the same title as the movie. Library catalogs don't record which book a film was based on, and a shared title isn't enough (the *Dog Soldiers* werewolf movie was linked to Robert Stone's unrelated novel). Disc pages now show only disc links.
- When the library has both the DVD and the Blu-ray of a movie, both are listed, with the format of the Amazon page first. Previously only one was shown.

**0.6.0** (2026-11-22)
- Added DVD and Blu-ray support: disc listings are looked up by UPC (from Amazon's "Item model number"), falling back to an exact-title search of the library's DVDs and Blu-rays when there's no UPC or no exact match. Disc links always name the format (DVD or Blu-ray) and open the matching catalog record. When the library has a novel with the movie's title, a book link appears first.

**0.5.1** (2026-08-30)
- Fixed: books whose Amazon ASIN doesn't encode their ISBN — common for newer or self-published titles, especially ones with a 979-prefixed ISBN-13, which has no ISBN-10 form at all — now get a library lookup, by reading the ISBN out of Amazon's product-details panel instead of failing silently.

**0.5.0** (2026-08-08)
- Added support for 13 more Bay Area libraries on BiblioCommons (Alameda County, Contra Costa County, Hayward, Livermore, Marin County, Napa County, Oakland, Palo Alto, Pleasanton, San José, San Mateo County, Santa Clara County, and Sonoma County), selectable from a new options page and synced via `chrome.storage.sync`.
- Successful lookups are now cached per library for the browser session, so switching between editions/formats of the same book, or reloading, doesn't re-fetch from BiblioCommons.
- Added error handling: a BiblioCommons outage or network failure now shows a message in place of the lookup link instead of failing silently.
- Tightened the ISBN regex to match only exact ISBN-10-length strings.
- Restored the tooltip on the injected library link.

**0.4.5** (2026-08-02)
- Switched from San Francisco Public Library's legacy online catalog to its BiblioCommons-based catalog.

**0.4.0** (2026-08-02)
- Ported the extension to Chrome's Manifest V3, replacing the always-running background page with an on-demand service worker.

Versions before 0.4.0 predate this repository's release history.
