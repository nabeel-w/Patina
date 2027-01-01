# The website

[nabeel-w.github.io/Patina](https://nabeel-w.github.io/Patina/) is made from the documents in this repository. There is no second copy of their text: change the document, and the page changes with it.

**Status:** built, tested in CI, and [published from `main`](#publishing).

```sh
bun run site      # into dist/site
bun site/serve.ts # look at it on http://localhost:4321/Patina/
```

| File | What it does |
| --- | --- |
| `pages.ts` | Which documents are shown, where, and what search engines read about each |
| `home.ts` | The first page. Its tables of errors are read from the documents |
| `render.ts`, `diagram.ts` | Turn a document into a page, with links that work there, and draw its diagrams |
| `release.ts` | Finds the newest release that has installers, for the download links |
| `strip.ts`, `assets/play.js` | The two things to play with on the first page: a strip to make pass, and voxels around a hole. Their materials and errors are read from the repository too |
| `layout.ts`, `build.ts` | The frame around each page, the sitemap, and the files for AI assistants |
| `assets/`, `screens/` | The style, the small scripts, and screenshots of the app on Windows that the documents don't show |

- **A broken link, a missing picture or a diagram that can't be drawn stops the build.**
- **A new document** isn't shown until it is in `pages.ts`. A test says so if one in `docs/` is missing.
- **Visitors load nothing from other sites.** No fonts, no counting, no cookies.

- **It works on a phone.** At 320, 390, 768, 1024 and 1280 pixels no page is wider than the screen, looked at in Chrome. It hasn't been tried on a real phone or in another browser.
- **On a small screen** the pages are in a menu that slides in from the left, and "On this page" stays at the top as a list that opens.
- **Without JavaScript** everything can be read. The menu works, and only the two things to play with are missing.

## Being found

- **For search engines:** each page has its own title, description, address, preview picture and [structured data](https://schema.org), and `sitemap.xml` lists them with the day of their last change.
- **For AI assistants:** `llms.txt` is a map of the site, `llms-full.txt` has the main documents in one file, and each page has a Markdown copy beside it. The first page answers common questions in sentences that stand alone.
- **There is no `robots.txt`.** It only counts at the root of a domain, which here is `nabeel-w.github.io`, not `/Patina/`. So the sitemap has to be given to Google and Bing once by hand, in their Search Console and Webmaster Tools.

## Publishing

[pages.yml](../.github/workflows/pages.yml) builds the site on every pull request that could change it. It publishes it after each merge to `main`, and [release.yml](../.github/workflows/release.yml) starts it after each release, so that the download links lead to the newest one.

GitHub Pages is switched on for this repository. In a fork, someone who can change its settings has to do that once, under **Settings → Pages → Source → GitHub Actions**, or the publishing step fails. Its address is in `paths.ts`.
