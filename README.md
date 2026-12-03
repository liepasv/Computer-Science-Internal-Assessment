# Driving Theory Practice

A browser-based practice tool for the Lithuanian learner driver theory exam.
Plain HTML, CSS (Tailwind) and JavaScript — no server-side code. The stylesheet
`css/styles.css` is built from Tailwind once and committed, so the app works
without an internet connection. After changing class names, rebuild it with
`npx tailwindcss@3.4.17 -i css/input.css -o css/styles.css --minify`.

## Running it

Serve the folder over http and open the address it prints:

```
python3 -m http.server 8000
```

The server runs on the same computer and nothing is sent anywhere else: the
app works with the internet switched off. It is needed only because browsers
do not let a page that was opened as a file read other files by itself.

Opening `index.html` straight from disk therefore still works, but Chrome,
Edge and Safari block the automatic loading of the built-in question bank;
the app then explains this and offers a button to select
`database/db.en.csv` or `database/db.lt.csv` by hand. Results saved that way
are kept separately from those saved through the server, because the browser
treats the two addresses as different sites. For the same reason the history
saved on port 8000 is not shown on another port, and each browser on each
device has its own: use Export and Import on the history screen to move it.

## Question banks

| File | Contents |
|---|---|
| `database/db.lt.csv` | 221 questions in Lithuanian |
| `database/db.en.csv` | the same 221 questions in English |

Both files share the same `id`, `correct`, `difficulty` and `picture` columns
and differ only in wording, so a question keeps its identity across languages
and results carry over between them. The English file is generated from the
Lithuanian one by `tools/build_en_bank.py`, which copies those four columns
from the source so a translation cannot move the correct answer:

```
python3 tools/build_en_bank.py            # rebuild and verify
python3 tools/build_en_bank.py --verify   # verify only
```

The Lithuanian text follows the official Kelių eismo taisyklės. The English
version is a translation for study purposes — where the two differ, the
Lithuanian text and the rules themselves are the authority.

Users can also load their own CSV together with their own images from the
start screen; the `picture` column then holds either a selected file's name or
a full `https://` link.

## Layout

```
index.html      four screens: start, quiz, results, history
css/styles.css  Tailwind classes used by the app, built by tailwind.config.js
src/csv.js      CSV parsing and question validation
src/storage.js  localStorage: profiles, session history, statistics
src/i18n.js     interface translations (en / lt)
src/bank.js     question sources and image resolution
src/session.js  session logic, timer, scoring
src/ui.js       quiz and results rendering
src/history.js  history screen, progress chart, mistake review
src/app.js      shared state and event listeners
tests/          structural and functional tests (see tests/README.md)
tools/          test-data and English-bank build scripts
```

## Tests

```
npm install                                      # once: installs the test tool (Playwright)
npx playwright install chromium firefox webkit   # once: downloads the three browsers
npm test                                         # all tests in Chromium, Firefox and WebKit
```

Node.js 20 or newer is needed for the tests only, not for the app.

See `tests/README.md` for what the tests are and how to run the structural
tests in any browser without Node.js. Other tools:

```
python3 tools/make_test_data.py    # rebuild the test CSV files
python3 tools/random_test_odds.py  # chance that a test of randomness fails by accident
node tools/measure_storage.js      # localStorage limit and size of a stored session
node tools/record_video.js out/    # record the demonstration video (.webm)
```
