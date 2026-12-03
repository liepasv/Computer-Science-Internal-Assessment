# Tests

## Running them

Everything needed is fixed in `package.json`, so the same three commands give
the same test tool and the same browser versions on any computer with
[Node.js](https://nodejs.org) 20 or newer:

```
npm install                                      # once: installs Playwright 1.63.0
npx playwright install chromium firefox webkit   # once: downloads the three browsers
npm test                                         # runs every test in all three browsers
```

`npm test` starts its own small web server, so nothing else has to be running.
It takes about five minutes, prints PASS or FAIL for every test and writes
`results.json` and the three screenshots.

To run one browser only: `node tests/run_tests.js firefox`. Such a partial run
prints its results but leaves `results.json` and the screenshots as they were
and does not judge F18, because that test needs all three browsers.

Without Node.js the structural tests can still be run in any browser,
including Safari on a Mac or a phone: serve the project folder
(`python3 -m http.server 8000`), open
`http://localhost:8000/tests/test.html` and read the table. The page prints
the browser it ran in and the time, so a screenshot of it is complete evidence.

## Files

| File | What it is |
|---|---|
| `test.html` | Structural (white-box) tests S1–S36. They call the functions of the real application, loaded in a frame. |
| `run_tests.js` | Runs `test.html` and the functional (black-box) tests F1–F28 in Chromium (the engine of Chrome and Edge), Firefox and WebKit (the engine of Safari), and writes `results.json`. |
| `data/` | Test CSV files, rebuilt by `python3 tools/make_test_data.py` |
| `results.json` | The last full run: every result in every browser, every time that was measured (10 loads and 30 answers per browser), the browser versions, the operating system, the processor and the versions of Node.js and Playwright |
| `structural_results*.png` | Screenshot of `test.html` in each browser |
| `results_before_feedback.txt` | The same tests run against commit `d627afb`, before the timer rounding, the check of quotation marks and the check of question ids were added: S32–S36, F10, F25, F26 and F28 fail there |
| `results_before_fix.txt` | The first version of the tests run against commit `12a16ba`: S4 (escaped quotes), F15 (key hint on the quiz screen) and F24 (no internet) fail there |
| `storage_limits.txt` | Output of `node tools/measure_storage.js`: how much localStorage accepts in each browser, and how much one session needs, from the smallest record to the largest that the built-in banks can produce |
| `shuffle_comparison.txt` | Output of `node tools/compare_shuffles.js`: Fisher–Yates against `sort(() => Math.random() - 0.5)` |

The functional tests only click, type and upload files, as a user would. The
correct answers are looked up in the CSV file that was loaded, never read from
the application's variables.

## Tests of random behaviour

A shuffle cannot be tested by expecting one fixed order, and two random
sessions are allowed to look alike. The tests therefore check:

- **the algorithm exactly** (S35): `shuffle()` takes the source of random
  numbers as an optional second argument; with a fixed sequence the order is
  worked out by hand and must match;
- **the distribution** (S10): 60,000 shuffles of three items, each of the six
  orders within 10,000 ± 500. One count has a standard deviation of 91, so the
  tolerance is 5.5 standard deviations and a correct shuffle fails by chance
  less than once in a million runs;
- **the interface** (F4): at least 10 different first questions in 20 sessions,
  which a fair shuffle misses with a chance of 1.7 × 10⁻¹³.

F19 has to wait for one edited question to be drawn: a session shows it with a
chance of 30 in 221, so the test plays up to 150 sessions, and misses it with a
chance of 3 × 10⁻¹⁰.

The test build of Firefox lets a page opened from the disk read other files,
which the Firefox that users install does not. `run_tests.js` switches that
setting back to the normal one, so F27 shows what a user would see.

`python3 tools/random_test_odds.py` prints these calculations.
