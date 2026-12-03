// Measures the two facts behind the limits of browser storage that the
// report discusses (Criterion D, Technique 6):
//   1. how many characters localStorage accepts before it refuses a write
//   2. how many characters one stored session needs, from the smallest
//      record to the largest that the built-in banks can produce
// It runs in the same three browsers as the tests and writes
// tests/storage_limits.txt.
//
//   node tools/measure_storage.js      (needs the playwright package)

const http = require("http");
const fs = require("fs");
const path = require("path");
const playwright = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const PORT = 8795;
const ENGINES = { chromium: "Chromium", firefox: "Firefox", webkit: "WebKit" };
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".csv": "text/csv", ".jpg": "image/jpeg" };

function serve() {
    const server = http.createServer(function (req, res) {
        const file = path.join(ROOT, decodeURIComponent(req.url.split("?")[0]));
        if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise(function (done) { server.listen(PORT, function () { done(server); }); });
}

// Runs inside the page, with one built-in bank loaded. Plays whole sessions
// through the app's own functions and returns the length of the record
// that the app stored for each:
//   right   - 20 random sessions with every answer right (the smallest record)
//   wrong   - 20 random sessions with every answer wrong
//   largest - the largest record this bank can produce: the 30 questions whose
//             wrong answers need the most room, each answered with the wrong
//             option that needs the most room
function sessionSizes() {
    activeProfile = "__storage_measure__";
    document.getElementById("timer-toggle").checked = false;

    // What the app stores for one wrong answer (the same fields as handleAnswer in ui.js)
    function wrongAnswerSize(q, chosen) {
        return JSON.stringify({ qid: q.id, chosen: chosen, correct: q.correct, difficulty: q.difficulty, ok: false,
            text: truncate(q.text, SNIPPET_QUESTION), chosenText: truncate(q.options[chosen - 1], SNIPPET_OPTION),
            correctText: truncate(q.options[q.correct - 1], SNIPPET_OPTION) }).length;
    }
    function wrongOptions(q) {
        return [1, 2, 3, 4].filter(function (n) { return n !== q.correct && q.options[n - 1] && q.options[n - 1].length > 0; });
    }
    function costliestWrong(q) {
        return wrongOptions(q).reduce(function (best, n) { return wrongAnswerSize(q, n) > wrongAnswerSize(q, best) ? n : best; });
    }
    function play(choose) {
        localStorage.removeItem(historyKey(activeProfile));
        startSession("all");
        while (currentIndex < sessionQuestions.length && !document.getElementById("screen-quiz").classList.contains("hidden")) {
            handleAnswer(choose(sessionQuestions[currentIndex]));
            nextQuestion();
        }
        const stored = localStorage.getItem(historyKey(activeProfile));
        localStorage.removeItem(historyKey(activeProfile));
        return stored.length - 2;      // without the [ ] of the list around the one record
    }
    function range(sizes) {
        sizes.sort(function (a, b) { return a - b; });
        return { min: sizes[0], median: sizes[Math.floor(sizes.length / 2)], max: sizes[sizes.length - 1] };
    }

    const right = [], wrong = [];
    for (let i = 0; i < 20; i++) {
        right.push(play(function (q) { return q.correct; }));
        wrong.push(play(function (q) { return wrongOptions(q)[0]; }));
    }

    const wholeBank = questions;
    questions = wholeBank.slice().sort(function (a, b) {
        return wrongAnswerSize(b, costliestWrong(b)) - wrongAnswerSize(a, costliestWrong(a));
    }).slice(0, 30);
    const largest = play(costliestWrong);
    questions = wholeBank;

    return { right: range(right), wrong: range(wrong), largest: largest, bankSize: wholeBank.length };
}

// Runs inside the page. Adds text to one key until the browser refuses,
// first in large steps and then in smaller ones, and returns the number
// of characters (key + value) that fitted.
function storageLimit() {
    localStorage.clear();          // so that the figure is the whole allowance of the site
    const key = "dtp.quota.measure";
    let value = "";
    for (let step = 1048576; step >= 1; step = Math.floor(step / 2)) {
        for (;;) {
            try { localStorage.setItem(key, value + "x".repeat(step)); value += "x".repeat(step); }
            catch (e) { break; }
        }
    }
    localStorage.removeItem(key);
    return key.length + value.length;
}

(async function main() {
    const server = await serve();
    const n = function (x) { return x.toLocaleString("en"); };
    const lines = ["Measured " + new Date().toISOString().slice(0, 10) + " by tools/measure_storage.js on http://localhost:" + PORT,
                   "A session = 30 questions of a built-in bank. A wrong answer also stores short pieces",
                   "of the question and of two options, so it needs more room than a right one.",
                   "\"Largest possible\" = the 30 questions whose wrong answers need the most room, all",
                   "answered wrongly; no session of that bank can need more. The app keeps at most",
                   "100 sessions for one profile.", ""];
    for (const engine of Object.keys(ENGINES)) {
        const browser = await playwright[engine].launch();
        const page = await browser.newPage();
        page.on("dialog", function (d) { d.accept(); });
        await page.goto("http://localhost:" + PORT + "/index.html");
        await page.click("#lang-en");
        await page.waitForFunction("currentLanguage === 'en' && questions.length > 0");
        const en = await page.evaluate("(" + sessionSizes + ")()");
        await page.reload();                 // back to the start screen, where the language is chosen
        await page.click("#lang-lt");
        await page.waitForFunction("currentLanguage === 'lt' && questions.length > 0");
        const lt = await page.evaluate("(" + sessionSizes + ")()");
        const limit = await page.evaluate("(" + storageLimit + ")()");
        const typical = 100 * Math.max(en.wrong.median, lt.wrong.median);
        const worst = 100 * Math.max(en.largest, lt.largest);
        lines.push(ENGINES[engine] + " " + browser.version());
        lines.push("  localStorage accepts " + n(limit) + " characters for this site");
        [["English", en], ["Lithuanian", lt]].forEach(function (bank) {
            const m = bank[1];
            lines.push("  " + bank[0] + " bank (" + m.bankSize + " questions), one session:");
            lines.push("    all right, 20 random sessions: " + n(m.right.min) + " to " + n(m.right.max) + " characters");
            lines.push("    all wrong, 20 random sessions: " + n(m.wrong.min) + " to " + n(m.wrong.max) + " characters (median " + n(m.wrong.median) + ")");
            lines.push("    all wrong, largest possible:   " + n(m.largest) + " characters");
        });
        lines.push("  100 sessions of the median all-wrong size: " + n(typical) + " characters = " + (100 * typical / limit).toFixed(1) + "% of the limit");
        lines.push("  100 sessions of the largest possible size: " + n(worst) + " characters = " + (100 * worst / limit).toFixed(1) + "% of the limit");
        lines.push("  profiles with 100 largest possible sessions that fit: " + Math.floor(limit / worst));
        lines.push("");
        await browser.close();
    }
    fs.writeFileSync(path.join(ROOT, "tests", "storage_limits.txt"), lines.join("\n"));
    console.log(lines.join("\n"));
    server.close();
})();
