// ============================================================
// run_tests.js — runs every test in three browsers and saves the results
//
//   npm install                                        (once: installs Playwright)
//   npx playwright install chromium firefox webkit     (once: downloads the browsers)
//   npm test                                           (or: node tests/run_tests.js)
//
//   node tests/run_tests.js firefox        runs one browser only (a partial run:
//                                          it prints its results but leaves
//                                          tests/results.json as it was)
//
// For each browser it:
// 1. Serves the project folder over http, as a user would.
// 2. Opens tests/test.html, which runs the structural tests.
// 3. Runs the functional (black-box) tests: each one drives the
//    real interface with clicks, key presses and file uploads,
//    without calling the app's functions.
// Then it writes tests/results.json (every result and every time
// measured, with the browser versions and the computer) and prints
// a summary.
// ============================================================

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const url = require("url");
const playwright = require("playwright");

// The three browser engines. WebKit is the engine of Safari; Chromium
// is the engine of Chrome and Edge.
const ENGINES = { chromium: "Chromium", firefox: "Firefox", webkit: "WebKit" };

const args = process.argv.slice(2);
const chosen = args.filter(function (a) { return ENGINES[a]; });
const engines = chosen.length > 0 ? chosen : Object.keys(ENGINES);
const projectArg = args.filter(function (a) { return !ENGINES[a] && !a.startsWith("--"); })[0];

const PROJECT = projectArg ? path.resolve(projectArg) : path.resolve(__dirname, "..");
const DATA = path.join(__dirname, "data");
const PORT = 8790;

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".csv": "text/csv",
                ".jpg": "image/jpeg", ".png": "image/png", ".json": "application/json" };

// Minimal static file server, so no extra tools are needed
function serve(root, port) {
    const server = http.createServer(function (req, res) {
        const file = path.join(root, decodeURIComponent(req.url.split("?")[0]));
        if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.writeHead(404); res.end(); return;
        }
        res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise(function (done) { server.listen(port, function () { done(server); }); });
}

let functional = [];      // results of the browser being tested
let measurements = {};    // every time measured in that browser
function record(id, criterion, test, expected, actual, pass) {
    functional.push({ id, criterion, test, expected, actual: String(actual), pass: !!pass });
    console.log((pass ? "PASS " : "FAIL ") + id + " — " + actual);
}

function median(values) {
    const sorted = values.slice().sort(function (a, b) { return a - b; });
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// ----- helpers that only use what a user can see or do -----

async function openApp(browser, base) {
    const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
    page.on("dialog", function (d) { d.accept(); });
    await page.goto(base + "/index.html");
    await page.waitForSelector("#load-status:not(.hidden)");
    return page;
}

async function uploadBank(page, file) {
    await page.click("#mode-custom");
    await page.setInputFiles("#custom-csv-input", path.join(DATA, file));
    await page.waitForFunction(function () {
        const el = document.getElementById("load-status");
        return !el.classList.contains("hidden") && el.textContent.length > 0;
    });
    return page.textContent("#load-status");
}

// Chooses another question file on a page that already shows one, and
// waits until the message under the picker has changed
async function chooseAnotherBank(page, file) {
    const before = await page.textContent("#load-status");
    await page.setInputFiles("#custom-csv-input", path.join(DATA, file));
    await page.waitForFunction(function (old) { return document.getElementById("load-status").textContent !== old; },
                               before, { timeout: 5000 }).catch(function () {});
    return page.textContent("#load-status");
}

// Presses Tab until the wanted control has the keyboard focus, as a user
// without a mouse would, and returns the number of presses (-1 if never)
async function tabTo(page, selector) {
    for (let presses = 1; presses <= 60; presses++) {
        await page.keyboard.press("Tab");
        const focused = await page.evaluate(function (sel) { return document.activeElement === document.querySelector(sel); }, selector);
        if (focused) return presses;
    }
    return -1;
}

const progress = function (page) { return page.textContent("#question-progress"); };
const scoreShown = async function (page) { return parseInt((await page.textContent("#score-display")).replace(/\D/g, "")); };

// The question text and options identify a question; the tests find the
// correct answer the way a person checking a key would: by looking it up
// in the CSV file that was loaded, never by reading the app's variables
function loadKey(file) {
    const text = fs.readFileSync(file, "utf8");
    const key = {};
    // the test files contain no quoted line breaks except quoted.csv, which is not used here
    text.split(/\r?\n/).slice(1).filter(Boolean).forEach(function (line) {
        const f = line.split(",");
        key[f[1]] = { correct: parseInt(f[6]), difficulty: parseInt(f[7]), id: f[0] };
    });
    return key;
}

// What makes the question on screen different from every other one. The
// text alone is not enough: several questions of the built-in bank ask
// "What does this sign mean?" and differ only in their picture and options.
async function questionIdentity(page) {
    return page.evaluate(function () {
        const image = document.getElementById("question-image");
        const container = document.getElementById("question-image-container");
        const shown = container && !container.classList.contains("hidden");
        const options = Array.from(document.querySelectorAll("#answer-buttons button")).map(function (b) { return b.textContent; });
        return [document.getElementById("question-text").textContent,
                shown ? image.getAttribute("src") : "", options.join(" / ")].join(" | ");
    });
}

async function currentQuestion(page, key) {
    const text = await page.textContent("#question-text");
    return Object.assign({ text: text }, key[text]);
}

async function answer(page, option) {
    await page.click('#answer-buttons button[data-index="' + option + '"]');
}

async function next(page) {
    await page.click("#next-btn");
}

async function playSession(page, key, chooseRight) {
    const total = parseInt((await progress(page)).match(/of (\d+)/)[1]);
    const seen = [];
    for (let i = 0; i < total; i++) {
        const q = await currentQuestion(page, key);
        seen.push(q);
        await answer(page, chooseRight(q) ? q.correct : (q.correct % 4) + 1);
        await next(page);
    }
    return seen;
}

async function resultsText(page) {
    await page.waitForSelector("#screen-results:not(.hidden)");
    return page.textContent("#screen-results");
}


async function runFunctional(browser, base) {
    const fixedKey = loadKey(path.join(DATA, "fixed_30.csv"));
    const smallKey = loadKey(path.join(DATA, "small_10.csv"));
    let page, text;

    // F1 — built-in bank loads automatically
    page = await openApp(browser, base);
    const status = await page.textContent("#load-status");
    const statusClass = await page.getAttribute("#load-status", "class");
    const startEnabled = await page.isEnabled("#start-btn");
    record("F1", "CfS 1", "Open the app; built-in bank loads", "\"Loaded 221 valid questions.\" in green; Start enabled",
        "\"" + status + "\"; " + (statusClass.includes("green") ? "green" : "not green") + "; Start " + (startEnabled ? "enabled" : "disabled"),
        status === "Loaded 221 valid questions." && statusClass.includes("green") && startEnabled);

    // F2 — a file with invalid rows
    text = await uploadBank(page, "mixed_10.csv");
    record("F2", "CfS 1", "Upload mixed_10.csv (7 valid, 3 invalid rows)", "7 loaded, 3 skipped, session can start",
        "\"" + text + "\"; Start " + (await page.isEnabled("#start-btn") ? "enabled" : "disabled"),
        text.includes("Loaded 7 valid questions.") && text.includes("Skipped 3 invalid rows.") && await page.isEnabled("#start-btn"));
    await page.close();

    // F3 — a full session has 30 unique questions
    page = await openApp(browser, base);
    await page.click("#start-btn");
    const firstLabel = await progress(page);
    const texts = [];
    let lastLabel = "";
    for (let i = 0; i < 30; i++) {
        texts.push(await questionIdentity(page));
        lastLabel = await progress(page);
        await page.click("#answer-buttons button >> nth=0");
        await next(page);
    }
    record("F3", "CfS 2", "Full session on the built-in bank; note the text, picture and options of every question", "30 questions, none repeated; \"Question 1 of 30\" … \"Question 30 of 30\"",
        texts.length + " questions, " + new Set(texts).size + " unique; \"" + firstLabel + "\" … \"" + lastLabel + "\"",
        texts.length === 30 && new Set(texts).size === 30 && firstLabel === "Question 1 of 30" && lastLabel === "Question 30 of 30");

    // F4 — the order is random. Two random sessions may start with the same
    // question, so no single pair is expected to differ; instead 20 sessions
    // are started and the number of different first questions is counted.
    // With 221 questions a fair shuffle gives fewer than 10 different ones
    // with a chance of 1.7 × 10^-13 (calculated in tools/random_test_odds.py).
    await page.click("#restart-btn");
    const firstQuestions = [];
    for (let s = 0; s < 20; s++) {
        await page.click("#start-btn");
        firstQuestions.push(await questionIdentity(page));
        await page.click("#quit-btn");              // nothing answered: straight back to the start screen
        await page.waitForSelector("#screen-load:not(.hidden)");
    }
    const differentFirst = new Set(firstQuestions).size;
    record("F4", "CfS 2", "Start 20 sessions and note the first question of each",
        "at least 10 different first questions; a fair shuffle gives fewer with a chance of 1.7 × 10⁻¹³, and no two sessions are required to differ",
        differentFirst + " different first questions in 20 sessions", differentFirst >= 10);
    await page.close();

    // F5 — fewer than 30 questions available
    page = await openApp(browser, base);
    await uploadBank(page, "small_10.csv");
    await page.click("#start-btn");
    const smallLabel = await progress(page);
    const smallSeen = await playSession(page, smallKey, function () { return true; });
    record("F5", "CfS 2", "Upload small_10.csv and play the session", "10 questions, no crash, \"Question 1 of 10\"",
        "\"" + smallLabel + "\", " + smallSeen.length + " questions played, results shown: " + (await resultsText(page)).includes("Session Complete"),
        smallLabel === "Question 1 of 10" && smallSeen.length === 10);
    await page.close();

    // F6 — weighted scoring
    page = await openApp(browser, base);
    await uploadBank(page, "fixed_30.csv");
    await page.click("#start-btn");
    const rises = {};
    while (Object.keys(rises).length < 3) {
        const q = await currentQuestion(page, fixedKey);
        const before = await scoreShown(page);
        if (rises[q.difficulty] === undefined) {
            const badge = await page.textContent("#difficulty-badge");
            await answer(page, q.correct);
            rises[q.difficulty] = badge + " +" + ((await scoreShown(page)) - before);
        } else {
            await answer(page, q.correct);
        }
        await next(page);
    }
    record("F6", "CfS 3", "Answer an Easy, a Medium and a Hard question correctly", "label shown; score rises by 1, 2, 3",
        [rises[1], rises[2], rises[3]].join(", "), rises[1] === "Easy +1" && rises[2] === "Medium +2" && rises[3] === "Hard +3");

    // F7 / F8 — immediate feedback
    let q = await currentQuestion(page, fixedKey);
    const wrongOption = (q.correct % 4) + 1;
    await answer(page, wrongOption);
    const chosenClass = await page.getAttribute('#answer-buttons button[data-index="' + wrongOption + '"]', "class");
    const correctClass = await page.getAttribute('#answer-buttons button[data-index="' + q.correct + '"]', "class");
    const allDisabled = await page.$$eval("#answer-buttons button", function (b) { return b.every(function (x) { return x.disabled; }); });
    const msgWrong = await page.textContent("#feedback-message");
    record("F7", "CfS 4", "Choose a wrong option", "\"✗ Incorrect\"; chosen option red, correct option green; all options locked",
        "\"" + msgWrong + "\"; chosen " + (chosenClass.includes("red") ? "red" : "?") + ", correct " + (correctClass.includes("green") ? "green" : "?") + ", locked: " + allDisabled,
        msgWrong === "✗ Incorrect" && chosenClass.includes("red") && correctClass.includes("green") && allDisabled);
    await next(page);
    q = await currentQuestion(page, fixedKey);
    await answer(page, q.correct);
    const msgRight = await page.textContent("#feedback-message");
    const rightClass = await page.getAttribute('#answer-buttons button[data-index="' + q.correct + '"]', "class");
    const explanation = await page.isVisible("#explanation-text");
    record("F8", "CfS 4", "Choose the correct option", "\"✓ Correct!\"; option green; explanation shown",
        "\"" + msgRight + "\"; " + (rightClass.includes("green") ? "green" : "?") + "; explanation visible: " + explanation,
        msgRight === "✓ Correct!" && rightClass.includes("green") && explanation);
    await page.close();

    // F9 — accurate total
    page = await openApp(browser, base);
    await uploadBank(page, "fixed_30.csv");
    await page.click("#start-btn");
    await playSession(page, fixedKey, function () { return true; });
    const allRight = await resultsText(page);
    await page.click("#restart-btn");
    await page.click("#start-btn");
    await playSession(page, fixedKey, function (x) { return x.difficulty === 3; });
    const hardOnly = await resultsText(page);
    const grab = function (t) { return (t.match(/(\d+)out of (\d+) possible points \((\d+)%\)/) || []).slice(1).join("/"); };
    record("F9", "CfS 5", "fixed_30.csv: answer all 30 correctly; then only the 10 Hard ones", "60 of 60 (100%); then 30 of 60 (50%)",
        grab(allRight).replace(/\/(\d+)$/, " ($1%)") + "; " + grab(hardOnly).replace(/\/(\d+)$/, " ($1%)"),
        grab(allRight) === "60/60/100" && grab(hardOnly) === "30/60/50");
    await page.close();

    // F10 / F11 — optional timer
    page = await openApp(browser, base);
    await uploadBank(page, "small_10.csv");
    await page.check("#timer-toggle");
    await page.click("#start-btn");
    const wallStart = Date.now();
    const timerAtStart = (await page.textContent("#timer-display")).trim();
    for (let i = 0; i < 10; i++) {
        const sq = await currentQuestion(page, smallKey);
        await answer(page, sq.correct);
        if (i === 9) break;
        await next(page);
    }
    // The session is ended 7.75 s after it started: far from a whole second,
    // so rounding down (7) and rounding to the nearest second (8) differ
    await page.waitForTimeout(Math.max(0, 7750 - (Date.now() - wallStart)));
    await next(page);
    const wallSeconds = (Date.now() - wallStart) / 1000;
    const timedResults = await resultsText(page);
    const shownTime = (timedResults.match(/Time taken(\d+:\d\d)/) || [])[1];
    const shownSeconds = shownTime ? parseInt(shownTime.split(":")[0]) * 60 + parseInt(shownTime.split(":")[1]) : -1;
    measurements.timerSeconds = { shown: shownSeconds, measured: Number(wallSeconds.toFixed(3)) };
    record("F10", "CfS 6", "Timer on: play small_10.csv and end the session 7.75 s after the start, measured independently by the test script",
        "timer starts at 0:00; reported time is the measured time to the nearest second (0:08)",
        "start " + timerAtStart + "; app " + shownTime + ", measured " + wallSeconds.toFixed(2) + " s",
        timerAtStart === "0:00" && shownSeconds === Math.round(wallSeconds));
    await page.click("#restart-btn");
    await page.uncheck("#timer-toggle");
    await page.click("#start-btn");
    const timerVisible = await page.isVisible("#timer-display");
    await playSession(page, smallKey, function () { return true; });
    const untimed = await resultsText(page);
    record("F11", "CfS 6", "Timer off: complete a session", "no timer during the quiz; no time row on results",
        "timer visible: " + timerVisible + "; time row: " + untimed.includes("Time taken"),
        !timerVisible && !untimed.includes("Time taken"));
    await page.close();

    // F12 — results content
    page = await openApp(browser, base);
    await uploadBank(page, "fixed_30.csv");
    await page.click("#start-btn");
    let n = 0;
    await playSession(page, fixedKey, function () { n++; return n % 3 !== 0; });
    const r12 = await resultsText(page);
    const correct = parseInt((r12.match(/Correct answers(\d+)/) || [])[1]);
    const incorrect = parseInt((r12.match(/Incorrect answers(\d+)/) || [])[1]);
    const rows = ["Easy", "Medium", "Hard"].map(function (d) { return (r12.match(new RegExp(d + "(\\d+/\\d+ \\(\\d+%\\))")) || [])[1]; });
    // The three difficulty rows must add up to the totals shown above them
    const rowSums = rows.reduce(function (sum, row) {
        const parts = (row || "0/0").match(/(\d+)\/(\d+)/);
        return [sum[0] + parseInt(parts[1]), sum[1] + parseInt(parts[2])];
    }, [0, 0]);
    record("F12", "CfS 7", "Complete a session (every third answer wrong) and read the results screen",
        "total score; correct + incorrect = 30; correct/total and % for each difficulty, adding up to the totals",
        "score " + grab(r12).replace(/^(\d+)\/(\d+)\/(\d+)$/, "$1 of $2 ($3%)") + "; correct " + correct + " + incorrect " + incorrect + "; Easy " + rows[0] + ", Medium " + rows[1] + ", Hard " + rows[2],
        correct + incorrect === 30 && rows.every(Boolean) && grab(r12) !== "" && rowSums[0] === correct && rowSums[1] === 30);

    // F13 — restart without reload
    await page.evaluate(function () { window.__notReloaded = true; });
    await page.click("#restart-btn");
    await page.check("#timer-toggle");
    await page.click("#start-btn");
    const r13 = [await progress(page), await scoreShown(page), (await page.textContent("#timer-display")).trim(),
                 await page.evaluate(function () { return window.__notReloaded === true; })];
    record("F13", "CfS 8", "On the results screen press \"Start New Session\", then Start", "\"Question 1 of 30\", score 0, timer 0:00, page not reloaded",
        "\"" + r13[0] + "\", score " + r13[1] + ", timer " + r13[2] + ", not reloaded: " + r13[3],
        r13[0] === "Question 1 of 30" && r13[1] === 0 && r13[2] === "0:00" && r13[3]);
    await page.close();

    // F14 — performance with 500 questions. One measurement could be lucky,
    // so the bank is loaded 10 times, each time in a newly opened page, and
    // 30 answers are marked. The test passes only if the slowest of them is
    // inside the limit; every value goes into tests/results.json.
    const loadTimes = [];
    for (let run = 0; run < 10; run++) {
        if (run > 0) await page.close();
        page = await openApp(browser, base);
        await page.click("#mode-custom");
        const t0 = Date.now();
        await page.setInputFiles("#custom-csv-input", path.join(DATA, "valid_500.csv"));
        await page.waitForFunction(function () { return document.getElementById("load-status").textContent.includes("500"); });
        loadTimes.push(Date.now() - t0);          // from choosing the file to the message
    }
    await page.click("#start-btn");
    const answerTimes = [];
    for (let i = 0; i < 30; i++) {
        // From the click to the moment the browser is ready to draw the feedback
        const ms = await page.evaluate(function () {
            return new Promise(function (done) {
                const t = performance.now();
                document.querySelector("#answer-buttons button").click();
                requestAnimationFrame(function () { done(performance.now() - t); });
            });
        });
        answerTimes.push(Number(ms.toFixed(1)));
        await next(page);
    }
    measurements.loadMs = loadTimes;
    measurements.answerMs = answerTimes;
    const slowestLoad = Math.max.apply(null, loadTimes), slowestAnswer = Math.max.apply(null, answerTimes);
    record("F14", "Performance", "Upload valid_500.csv 10 times, each in a newly opened page (time from choosing the file to the message); then mark 30 answers (time from the click until the feedback is ready to be drawn)",
        "slowest load under 2 s; slowest answer under 0.2 s",
        "load ×10: median " + median(loadTimes) + " ms, slowest " + slowestLoad + " ms; answer ×30: median " +
            median(answerTimes).toFixed(1) + " ms, slowest " + slowestAnswer.toFixed(1) + " ms",
        slowestLoad < 2000 && slowestAnswer < 200);
    await page.close();

    // F15 — usability, measured on the interface
    page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
    const t15 = Date.now();
    await page.goto(base + "/index.html");
    await page.waitForSelector("#start-btn:not([disabled])");
    const readyMs = Date.now() - t15;
    await page.click("#start-btn");
    let alwaysVisible = true;
    for (let i = 0; i < 30; i++) {
        const label = await page.isVisible("#question-progress");
        const hint = await page.isVisible("#screen-quiz [data-i18n-html='load.tip']");
        const letters = await page.$$eval("#answer-buttons button span:first-child", function (s) { return s.map(function (x) { return x.textContent; }).join(""); });
        if (!label || !hint || !/^AB/.test(letters)) alwaysVisible = false;
        await page.click("#answer-buttons button >> nth=0");
        await next(page);
    }
    record("F15", "Usability", "Open the app with no setup and start a session; check every question screen",
        "session starts with one click after the bank loads; question number, A–D labels and key hint visible on all 30 questions",
        "Start ready after " + readyMs + " ms; 1 click to start; visible on every question: " + alwaysVisible,
        readyMs < 30000 && alwaysVisible);
    await page.close();

    // F16 — reliability with bad files
    page = await openApp(browser, base);
    const emptyMsg = await uploadBank(page, "empty.csv");
    const emptyStart = await page.isEnabled("#start-btn");
    await page.setInputFiles("#custom-csv-input", path.join(DATA, "header_only.csv"));
    await page.waitForTimeout(300);
    const headerMsg = await page.textContent("#load-status");
    const headerStart = await page.isEnabled("#start-btn");
    await page.setInputFiles("#custom-csv-input", path.join(DATA, "small_10.csv"));
    await page.waitForFunction(function () { return document.getElementById("load-status").textContent.includes("10"); });
    const retryMsg = await page.textContent("#load-status");
    record("F16", "Reliability", "Upload empty.csv, then header_only.csv, then a valid file", "error message; Start disabled; no crash; the valid file then loads",
        "\"" + emptyMsg + "\" (Start " + (emptyStart ? "enabled" : "disabled") + "); header only: Start " + (headerStart ? "enabled" : "disabled") + "; retry: \"" + retryMsg + "\"",
        emptyMsg.startsWith("No valid questions found.") && headerMsg.startsWith("No valid questions found.") && !emptyStart && !headerStart && retryMsg.startsWith("Loaded 10 valid questions."));
    await page.close();

    // F17 — keyboard only
    page = await openApp(browser, base);
    await uploadBank(page, "fixed_30.csv");
    const tabsToStart = await tabTo(page, "#start-btn");
    await page.keyboard.press("Enter");
    for (let i = 0; i < 30; i++) {
        const kq = await currentQuestion(page, fixedKey);
        await page.keyboard.press(["a", "b", "c", "d"][kq.correct - 1]);
        await page.keyboard.press("Enter");
    }
    const keyboardResults = await resultsText(page);
    const tabsToRestart = await tabTo(page, "#restart-btn");
    await page.keyboard.press("Enter");
    const backOnStart = await page.isVisible("#screen-load");
    record("F17", "Accessibility", "Complete a session with the keyboard only (Tab to Start and Enter, A–D keys, Enter to continue, Tab to Start New Session and Enter)",
        "both buttons reached with Tab; no mouse needed; 60 of 60; back on the start screen",
        "Start reached with Tab: " + (tabsToStart > 0) + "; results \"" + grab(keyboardResults) + "\"; Start New Session reached with Tab: " + (tabsToRestart > 0) + "; start screen shown again: " + backOnStart,
        tabsToStart > 0 && tabsToRestart > 0 && grab(keyboardResults) === "60/60/100" && backOnStart);
    await page.close();

    // F18 — portability: decided at the end of the whole run, from the results in all three browsers
    // F19 — maintainability: change one cell of the CSV, no code
    // Only the application is copied, not the tests or the installed test tool
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "dtp-"));
    ["index.html", "css", "src", "database", "assets"].forEach(function (name) {
        fs.cpSync(path.join(PROJECT, name), path.join(copy, name), { recursive: true });
    });
    const bankFile = path.join(copy, "database", "db.en.csv");
    const lines = fs.readFileSync(bankFile, "utf8").split("\n");
    const original = lines[1].split(",")[1];
    lines[1] = lines[1].replace(original, "EDITED: " + original);
    fs.writeFileSync(bankFile, lines.join("\n"));
    const copyServer = await serve(copy, PORT + 1);
    page = await openApp(browser, "http://localhost:" + (PORT + 1));
    // Play sessions until the edited question appears on screen. One session
    // shows it with a chance of 30 in 221; in 150 sessions it is missed only
    // with a chance of 3 × 10^-10 (tools/random_test_odds.py)
    let found = false;
    for (let s = 0; s < 150 && !found; s++) {
        await page.click("#start-btn");
        for (let i = 0; i < 30; i++) {
            if ((await page.textContent("#question-text")).startsWith("EDITED:")) { found = true; break; }
            await page.click("#answer-buttons button >> nth=0");
            await next(page);
        }
        if (!found) await page.click("#restart-btn");
    }
    const sourceFiles = ["index.html", "css/styles.css"].concat(fs.readdirSync(path.join(PROJECT, "src")).map(function (f) { return "src/" + f; }));
    const srcChanged = sourceFiles.some(function (f) {
        return fs.readFileSync(path.join(copy, f), "utf8") !== fs.readFileSync(path.join(PROJECT, f), "utf8");
    });
    record("F19", "Maintainability", "Edit the text of question 1 in a copy of db.en.csv only, reload, and play until it appears",
        "edited text appears in the app; no source file changed",
        "edited question shown: " + found + "; source files changed: " + srcChanged, found && !srcChanged);
    await page.close();

    // F28 — a quotation-mark mistake made while editing the built-in bank:
    // the question on line 2 of the copy gets an opening quote that is never closed
    lines[1] = lines[1].replace("EDITED: " + original, "\"" + original);
    fs.writeFileSync(bankFile, lines.join("\n"));
    page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
    await page.goto("http://localhost:" + (PORT + 1) + "/index.html");
    // Wait until the app has said something about the bank, whatever it is
    await page.waitForFunction(function () {
        return !document.getElementById("load-status").classList.contains("hidden") ||
               !document.getElementById("builtin-fallback").classList.contains("hidden");
    }, null, { timeout: 10000 }).catch(function () {});
    const builtinQuoteMsg = await page.textContent("#load-status");
    const builtinQuoteClass = await page.getAttribute("#load-status", "class");
    const downloadMsgShown = await page.isVisible("#builtin-status");
    record("F28", "Reliability (quotes)", "In the copy of db.en.csv, put an opening quotation mark that is never closed on line 2, and open the app",
        "red message naming line 2; Start disabled; no message about a failed download",
        "\"" + builtinQuoteMsg.slice(0, 77) + "…\"; " + (builtinQuoteClass.includes("red") ? "red" : "not red") + "; Start " +
            (await page.isEnabled("#start-btn") ? "enabled" : "disabled") + "; download message shown: " + downloadMsgShown,
        builtinQuoteMsg.startsWith("Line 2 of the file has a quotation mark") && builtinQuoteClass.includes("red") &&
        !(await page.isEnabled("#start-btn")) && !downloadMsgShown);
    await page.close();
    copyServer.close();
    fs.rmSync(copy, { recursive: true, force: true });

    // F20 — history and practising mistakes (extension of CfS 7)
    page = await openApp(browser, base);
    await uploadBank(page, "fixed_30.csv");
    await page.click("#start-btn");
    const missed = [];
    await playSession(page, fixedKey, function (x) { const right = x.difficulty !== 1; if (!right) missed.push(x.text); return right; });
    await resultsText(page);
    await page.click("#results-history-btn");
    const historyText = await page.textContent("#screen-history");
    await page.click("#history-back-btn");
    const drillLabel = await page.textContent("#drill-btn");
    await page.click("#drill-btn");
    const drillTexts = [];
    const drillTotal = parseInt((await progress(page)).match(/of (\d+)/)[1]);
    for (let i = 0; i < drillTotal; i++) {
        drillTexts.push(await page.textContent("#question-text"));
        await page.click("#answer-buttons button >> nth=0");
        await next(page);
    }
    const onlyMissed = drillTexts.every(function (t) { return missed.includes(t); }) && drillTexts.length === missed.length;
    record("F20", "CfS 9", "Miss the 10 Easy questions of fixed_30.csv; open history; then \"Practise my mistakes\"",
        "history lists the session; drill button offers 10; drill contains exactly the 10 missed questions",
        "history shows session: " + historyText.includes("20/30 correct") + "; button \"" + drillLabel.trim() + "\"; drill " + drillTexts.length + " questions, all previously missed: " + onlyMissed,
        historyText.includes("20/30 correct") && drillLabel.includes("(10)") && onlyMissed);
    await page.close();

    // F21 — own bank with own images
    page = await openApp(browser, base);
    await page.click("#mode-custom");
    await page.setInputFiles("#custom-images-input", [path.join(DATA, "images", "sign1.jpg"), path.join(DATA, "images", "sign2.jpg")]);
    await page.setInputFiles("#custom-csv-input", path.join(DATA, "with_images.csv"));
    await page.waitForFunction(function () { return document.getElementById("load-status").textContent.includes("Loaded"); });
    const imgMsg = await page.textContent("#load-status");
    await page.click("#start-btn");
    let imageShown = false;
    for (let i = 0; i < 3; i++) {
        const visible = await page.isVisible("#question-image");
        const src = await page.getAttribute("#question-image", "src");
        if (visible && src.startsWith("blob:")) imageShown = true;
        await page.click("#answer-buttons button >> nth=0");
        await next(page);
    }
    record("F21", "CfS 10", "Select sign1.jpg and sign2.jpg, then with_images.csv (which also names missing.jpg)",
        "3 questions loaded; missing.jpg reported; a selected picture is shown in the quiz",
        "\"" + imgMsg + "\"; picture shown: " + imageShown,
        imgMsg.includes("Loaded 3 valid questions.") && imgMsg.includes("missing.jpg") && imageShown);
    await page.close();

    // F22 — Lithuanian interface and bank
    page = await openApp(browser, base);
    await page.click("#lang-lt");
    await page.waitForFunction(function () { return document.getElementById("load-status").textContent.includes("Įkelta"); });
    const ltMsg = await page.textContent("#load-status");
    const ltStart = await page.textContent("#start-btn");
    record("F22", "Usability (language)", "Switch the interface to LT", "Lithuanian labels; Lithuanian bank of 221 questions loaded",
        "\"" + ltMsg + "\"; Start button \"" + ltStart + "\"", ltMsg === "Įkelta tinkamų klausimų: 221." && ltStart === "Pradėti testą");
    await page.click("#lang-en");
    await page.close();

    // F24 — no internet connection: every request to another host fails
    const offline = await browser.newContext({ viewport: { width: 900, height: 1000 } });
    await offline.route("**/*", function (route) {
        return route.request().url().startsWith(base) ? route.continue() : route.abort();
    });
    page = await offline.newPage();
    await page.goto(base + "/index.html");
    await page.waitForSelector("#load-status:not(.hidden)");
    const visibleScreens = await page.$$eval("[id^=screen-]", function (s) {
        return s.filter(function (x) { return getComputedStyle(x).display !== "none"; }).length;
    });
    await page.click("#start-btn");
    await page.click("#answer-buttons button >> nth=0");
    const offlineFeedback = await page.isVisible("#feedback-area");
    record("F24", "Reliability (offline)", "Block every request that leaves the computer, open the app and answer a question",
        "only the start screen is shown; the bank loads; a question can be answered",
        "screens shown at start: " + visibleScreens + "; status \"" + (await page.textContent("#load-status")) + "\"; feedback shown: " + offlineFeedback,
        visibleScreens === 1 && offlineFeedback);
    await offline.close();

    // F23 — ending a session early
    page = await openApp(browser, base);
    await page.click("#start-btn");
    // The points available for the three questions are read from their difficulty labels
    let pointsAnswered = 0;
    for (let i = 0; i < 3; i++) {
        pointsAnswered += { Easy: 1, Medium: 2, Hard: 3 }[(await page.textContent("#difficulty-badge")).trim()];
        await page.click("#answer-buttons button >> nth=0");
        await next(page);
    }
    await page.click("#quit-btn");
    const early = await resultsText(page);
    const earlyMax = parseInt((early.match(/out of (\d+) possible points/) || [])[1]);
    record("F23", "CfS 7 (end early)", "Answer 3 questions, then \"End session early\"",
        "\"Session Ended\"; \"Ended after 3 of 30\"; the score is out of the points of the 3 answered questions only",
        early.includes("Session Ended") + "; \"Ended after 3 of 30\": " + early.includes("Ended after 3 of 30") +
            "; out of " + earlyMax + " points, the 3 questions were worth " + pointsAnswered,
        early.includes("Session Ended") && early.includes("Ended after 3 of 30") && earlyMax === pointsAnswered);
    await page.close();

    // F25 — question ids that are repeated or missing
    page = await openApp(browser, base);
    const idMsg = await uploadBank(page, "duplicate_ids.csv");
    const idClass = await page.getAttribute("#load-status", "class");
    record("F25", "CfS 1 (ids)", "Upload duplicate_ids.csv (8 rows with their own id, 2 rows repeating an id, 1 row without an id)",
        "8 loaded, 3 skipped, 2 repeated ids reported, in amber; session can start",
        "\"" + idMsg + "\"; " + (idClass.includes("yellow") ? "amber" : "not amber") + "; Start " + (await page.isEnabled("#start-btn") ? "enabled" : "disabled"),
        idMsg.includes("Loaded 8 valid questions.") && idMsg.includes("Skipped 3 invalid rows.") &&
        idMsg.includes("Of these, rows that repeat an id already used: 2.") && idClass.includes("yellow") && await page.isEnabled("#start-btn"));

    // F26 — a quotation mark that is never closed
    const quoteMsg = await chooseAnotherBank(page, "unclosed_quote.csv");
    const quoteClass = await page.getAttribute("#load-status", "class");
    const quoteStart = await page.isEnabled("#start-btn");
    const retryAfterQuote = await chooseAnotherBank(page, "small_10.csv");
    record("F26", "Reliability (quotes)", "Upload unclosed_quote.csv (the quote opened on line 4 is never closed), then a valid file",
        "red message naming line 4; Start disabled; the valid file then loads",
        "\"" + (quoteMsg.length > 80 ? quoteMsg.slice(0, 77) + "…" : quoteMsg) + "\"; " + (quoteClass.includes("red") ? "red" : "not red") + "; Start " + (quoteStart ? "enabled" : "disabled") +
            "; retry: Start " + (await page.isEnabled("#start-btn") ? "enabled" : "disabled"),
        quoteMsg.startsWith("Line 4 of the file has a quotation mark") && quoteClass.includes("red") && !quoteStart &&
        retryAfterQuote.startsWith("Loaded 10 valid questions.") && await page.isEnabled("#start-btn"));
    await page.close();

    // F27 — no server at all: index.html opened straight from the disk.
    // Browsers refuse fetch() from a file:// page, so the built-in bank
    // cannot load by itself; the app must say so and offer the file picker.
    page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
    page.on("dialog", function (d) { d.accept(); });
    await page.goto(url.pathToFileURL(path.join(PROJECT, "index.html")).href);
    await page.waitForFunction(function () {
        return !document.getElementById("builtin-fallback").classList.contains("hidden") ||
               !document.getElementById("load-status").classList.contains("hidden");
    });
    const loadedAlone = await page.isVisible("#load-status");
    const fallbackText = loadedAlone ? "" : await page.textContent("#builtin-status");
    if (!loadedAlone) {
        await page.setInputFiles("#builtin-csv-input", path.join(PROJECT, "database", "db.en.csv"));
        await page.waitForFunction(function () { return document.getElementById("load-status").textContent.includes("Loaded"); });
    }
    const diskStatus = await page.textContent("#load-status");
    const storageWarning = await page.isVisible("#storage-warning");
    await page.click("#start-btn");
    await page.click("#answer-buttons button >> nth=0");
    const diskFeedback = await page.isVisible("#feedback-area");
    await page.click("#quit-btn");                    // end early, so the one answer is stored
    await resultsText(page);
    await page.click("#results-history-btn");       // the session must be listed in the history
    const diskSaved = !storageWarning && /[01]\/1 correct/.test(await page.textContent("#screen-history"));
    record("F27", "Reliability (no server)", "Open index.html straight from the disk (file://, no http server); if the bank does not load, select database/db.en.csv in the picker that is offered; answer a question and end the session",
        "the app explains that the bank could not load by itself and offers a file picker (or loads it); then 221 questions load, a question can be answered and the session appears in the history",
        (loadedAlone ? "bank loaded by itself" : "picker offered: \"" + fallbackText.trim().slice(0, 58) + "…\"") +
            "; then \"" + diskStatus + "\"; feedback shown: " + diskFeedback + "; session listed in the history: " + diskSaved,
        (loadedAlone || fallbackText.includes("could not be loaded automatically")) && diskStatus === "Loaded 221 valid questions." && diskFeedback && diskSaved);
    await page.close();
}


// Runs the structural page and the functional tests in one browser
async function runBrowser(engine, base) {
    functional = [];
    measurements = {};
    // The test build of Firefox lets a page opened from the disk read other
    // files; the Firefox that users install does not. The setting is put
    // back to that default so that F27 shows what a user would see.
    const browser = await playwright[engine].launch(engine === "firefox"
        ? { firefoxUserPrefs: { "security.fileuri.strict_origin_policy": true } } : {});
    const name = ENGINES[engine] + " " + browser.version();
    console.log("\n===== " + name + " =====");

    // Structural tests: wait until test.html reports that it has finished
    const page = await browser.newPage();
    await page.goto(base + "/tests/test.html");
    await page.waitForFunction(function () { return window.testsFinished === true; }, null, { timeout: 120000 });
    const structural = await page.evaluate(function () { return window.testResults; });
    structural.forEach(function (r) { console.log((r.pass ? "PASS " : "FAIL ") + r.id + " " + r.fn + " — " + r.actual); });
    if (completeRun) {
        await page.screenshot({ path: path.join(__dirname, "structural_results" + (engine === "chromium" ? "" : "_" + engine) + ".png"), fullPage: true });
    }
    await page.close();

    if (!args.includes("--structural-only")) {
        try {
            await runFunctional(browser, base);
        } catch (e) {
            // A test that cannot even finish is a failure, not a reason to lose the other results
            record("ERR", "test runner", "-", "no error", String(e.message).split("\n")[0], false);
        }
    }
    await browser.close();

    const failed = structural.concat(functional).filter(function (r) { return !r.pass; }).map(function (r) { return r.id; });
    return { engine: engine, name: name, structural: structural, functional: functional, measurements: measurements, failed: failed };
}

// Only a run of all tests in all three browsers replaces the saved results
const completeRun = engines.length === Object.keys(ENGINES).length && !args.includes("--structural-only");

(async function main() {
    const server = await serve(PROJECT, PORT);
    const base = "http://localhost:" + PORT;

    const runs = [];
    for (const engine of engines) {
        try {
            runs.push(await runBrowser(engine, base));
        } catch (e) {
            console.log("\n" + ENGINES[engine] + " could not be started: " + String(e.message).split("\n")[0]);
            console.log("Install it with: npx playwright install " + engine);
            runs.push({ engine: engine, name: ENGINES[engine] + " (not installed)", structural: [], functional: [], measurements: {}, failed: ["not run"] });
        }
    }

    // The first browser's results fill the tables of the report
    const first = runs[0];
    functional = first.functional;

    if (completeRun) {
        // F18 passes only if every other test passed in all three browser engines
        const perBrowser = runs.map(function (r) {
            const count = r.structural.length + r.functional.length;
            return r.name + ": " + (r.failed.length === 0 ? "all " + count + " passed" : "failed " + r.failed.join(", "));
        });
        const allThree = Object.keys(ENGINES).every(function (e) {
            return runs.some(function (r) { return r.engine === e && r.failed.length === 0 && r.structural.length > 0; });
        });
        record("F18", "Portability", "Run every other test in Chromium (the engine of Chrome and Edge), Firefox and WebKit (the engine of Safari), with no installation and no server-side code",
            "all other structural and functional tests pass in all three browsers",
            perBrowser.join("; "), allThree);
    }

    // Which version of the program was tested, when the folder is a git repository
    let commit = "";
    try {
        const git = function (command) {
            return require("child_process").execSync("git " + command, { cwd: PROJECT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
        };
        commit = git("rev-parse --short HEAD");
        if (git("status --porcelain -- index.html src css database") !== "") commit += " + changes not yet committed";
    } catch (e) {}

    const summary = {
        date: new Date().toISOString(),
        // Everything needed to repeat the run and to compare the times measured
        platform: os.platform() + " " + os.release(),
        cpu: os.cpus()[0].model + " × " + os.cpus().length,
        node: process.version,
        playwright: require("playwright/package.json").version,
        commit: commit,
        browser: first.name,
        structural: first.structural,
        functional: first.functional,
        browsers: runs.map(function (r) {
            return { engine: r.engine, name: r.name,
                     structuralPassed: r.structural.filter(function (x) { return x.pass; }).length, structuralTotal: r.structural.length,
                     functionalPassed: r.functional.filter(function (x) { return x.pass && x.id !== "F18"; }).length,
                     functionalTotal: r.functional.filter(function (x) { return x.id !== "F18"; }).length,
                     failed: r.failed, measurements: r.measurements,
                     // actual results of every test in this browser, for comparison
                     actual: r.structural.concat(r.functional).reduce(function (all, x) { all[x.id] = x.actual; return all; }, {}) };
        })
    };
    if (completeRun) {
        fs.writeFileSync(path.join(__dirname, "results.json"), JSON.stringify(summary, null, 2));
    } else {
        console.log("\nPartial run: tests/results.json and the screenshots were left as they were, and F18 (all three browsers) was not judged.");
    }

    console.log("\n===== Summary =====");
    summary.browsers.forEach(function (b) {
        console.log(b.name + ": structural " + b.structuralPassed + "/" + b.structuralTotal +
                    ", functional " + b.functionalPassed + "/" + b.functionalTotal +
                    (b.failed.length ? "  FAILED: " + b.failed.join(", ") : ""));
    });
    const f18 = first.functional.filter(function (r) { return r.id === "F18"; })[0];
    if (f18) console.log("F18 portability: " + (f18.pass ? "PASS" : "FAIL"));

    server.close();
    const allPassed = runs.every(function (r) { return r.failed.length === 0; }) && (!f18 || f18.pass);
    process.exit(allPassed ? 0 : 1);
})();
