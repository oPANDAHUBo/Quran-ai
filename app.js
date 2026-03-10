/*  ===================================================
    Quran Page-Flip Reader — Lightweight version
    Only renders 2 visible pages + 1 animating page.
    =================================================== */

const API_BASE = "https://api.alquran.cloud/v1";
const TOTAL_PAGES = 604;

let quranPages = {};      // { pageNumber: [ {ayah}, ... ] }
let translitPages = {};   // { pageNumber: [ {ayah with transliteration}, ... ] }
let surahList = [];
let currentSpread = 1;    // spread 1 = pages 1,2 — spread 2 = pages 3,4 — etc.
let isAnimating = false;
let pageContentCache = {};
let showTransliteration = false;  // toggle between Arabic and transliteration

// ─── Pagination ───
let allAyahsOrdered = [];         // flat ordered list: [{arabic, translit}, ...]
let arabicPagesData = [];         // arabicPagesData[i] = array of ayah objects for arabic page (i+1)
let arabicTotalPages = 0;
let arabicPaginated = false;
let translitPagesData = [];       // translitPagesData[i] = array of items for translit page (i+1)
let translitTotalPages = 0;
let translitPaginated = false;

// ─── Read-along state ───
let isListening = false;
let recognition = null;
let currentWordIndex = 0;       // index into the list of words on the current reading page
let readingPage = null;          // which page number the user is currently reading
let pageWords = [];              // flat list of word elements on the current reading page
let processedWordCount = 0;     // how many spoken words we've already processed (to avoid reprocessing interim)

// ─── DOM refs ───
const bookEl = document.getElementById("book");
const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const pageNumEl = document.getElementById("pageNum");
const surahSelect = document.getElementById("surahSelect");
const loader = document.getElementById("loader");

// The book has: left page (static), right page (static), flip overlay
const leftPage = document.getElementById("leftPage");
const rightPage = document.getElementById("rightPage");
const flipPage = document.getElementById("flipPage");
const flipFront = document.getElementById("flipFront");
const flipBack = document.getElementById("flipBack");

// ─── Initialise ───
async function init() {
    try {
        const [quranRes, surahRes, translitRes] = await Promise.all([
            fetch(`${API_BASE}/quran/quran-uthmani`).then(r => r.json()),
            fetch(`${API_BASE}/surah`).then(r => r.json()),
            fetch(`${API_BASE}/quran/en.transliteration`).then(r => r.json())
        ]);

        if (quranRes.code !== 200 || surahRes.code !== 200) {
            throw new Error("API returned an error");
        }

        surahList = surahRes.data;

        // Group ayahs by page number
        for (const surah of quranRes.data.surahs) {
            for (const ayah of surah.ayahs) {
                const pg = ayah.page;
                if (!quranPages[pg]) quranPages[pg] = [];
                quranPages[pg].push({
                    ...ayah,
                    surahNumber: surah.number,
                    surahName: surah.name,
                    surahEnglishName: surah.englishName
                });
            }
        }

        // Group transliteration ayahs by page number
        if (translitRes.code === 200) {
            for (const surah of translitRes.data.surahs) {
                for (const ayah of surah.ayahs) {
                    const pg = ayah.page;
                    if (!translitPages[pg]) translitPages[pg] = [];
                    translitPages[pg].push({
                        ...ayah,
                        surahNumber: surah.number,
                        surahName: surah.name,
                        surahEnglishName: surah.englishName,
                        surahEnglishNameTranslation: surah.englishNameTranslation
                    });
                }
            }
        }

        // Build flat ordered ayah list for pagination
        for (let pg = 1; pg <= TOTAL_PAGES; pg++) {
            const arabic = quranPages[pg] || [];
            const translit = translitPages[pg] || [];
            for (let i = 0; i < arabic.length; i++) {
                allAyahsOrdered.push({
                    arabic: arabic[i],
                    translit: translit[i] || null
                });
            }
        }

        // Paginate Arabic immediately (fast, no DOM)
        paginateArabic();

        populateSurahSelector();
        renderSpread(currentSpread);
        hideLoader();
    } catch (err) {
        console.error("Failed to load Quran data:", err);
        loader.querySelector("p").textContent = "حدث خطأ في تحميل البيانات";
        loader.querySelector(".loader-sub").textContent =
            "Please check your internet connection and refresh.";
        loader.querySelector(".spinner").style.display = "none";
    }
}

// ─── Surah selector ───
function populateSurahSelector() {
    for (const s of surahList) {
        const opt = document.createElement("option");
        opt.value = s.number;
        opt.textContent = `${s.number}. ${s.name} — ${s.englishName}`;
        surahSelect.appendChild(opt);
    }
    surahSelect.addEventListener("change", () => {
        if (!surahSelect.value) return;
        const num = parseInt(surahSelect.value);

        const pagesData = showTransliteration ? translitPagesData : arabicPagesData;
        for (let i = 0; i < pagesData.length; i++) {
            const page = pagesData[i];
            const found = showTransliteration
                ? page.some(item => item.arabic.surahNumber === num && item.arabic.numberInSurah === 1)
                : page.some(a => a.surahNumber === num && a.numberInSurah === 1);
            if (found) {
                goToPage(i + 1);
                break;
            }
        }
    });
}

// ─── Spread logic ───
// Spread N shows: right page = (N*2 - 1), left page = (N*2)
// In a mushaf: right side has the lower page number (RTL reading)
function spreadRightPage(spread) { return spread * 2 - 1; }
function spreadLeftPage(spread)  { return spread * 2; }
function pageToSpread(pg)        { return Math.ceil(pg / 2); }
function effectiveTotalPages()   { return showTransliteration ? translitTotalPages : arabicTotalPages; }
function maxSpread()             { return Math.ceil(effectiveTotalPages() / 2); }

// ─── Render a spread (no animation) ───
function renderSpread(spread) {
    const rp = spreadRightPage(spread);
    const lp = spreadLeftPage(spread);
    const tp = effectiveTotalPages();

    rightPage.innerHTML = getPageHTML(rp);
    leftPage.innerHTML = (lp <= tp) ? getPageHTML(lp) : endPageHTML();

    flipPage.classList.remove("flip-forward", "flip-backward");
    flipPage.style.display = "none";

    updatePageDisplay();
}

// ─── Flip forward (next spread — turn page left) ───
function flipForward() {
    if (isAnimating || currentSpread >= maxSpread()) return;
    isAnimating = true;

    const nextS = currentSpread + 1;
    const nextRight = spreadRightPage(nextS);
    const nextLeft = spreadLeftPage(nextS);

    // The flip page sits on the right side and flips to the left.
    // Front: current right page content (what you see before flip)
    // Back: next left page content (revealed as it flips over to the left side)
    const tp = effectiveTotalPages();
    flipFront.innerHTML = rightPage.innerHTML;
    flipBack.innerHTML = (nextLeft <= tp) ? getPageHTML(nextLeft) : endPageHTML();

    rightPage.innerHTML = getPageHTML(nextRight);
    leftPage.innerHTML = (nextLeft <= tp) ? getPageHTML(nextLeft) : endPageHTML();

    flipPage.style.display = "block";
    // Force reflow
    flipPage.offsetHeight;
    flipPage.classList.add("flip-forward");

    setTimeout(() => {
        flipPage.classList.remove("flip-forward");
        flipPage.style.display = "none";
        currentSpread = nextS;
        isAnimating = false;
        updatePageDisplay();
    }, 600);
}

// ─── Flip backward (previous spread — turn page right) ───
function flipBackward() {
    if (isAnimating || currentSpread <= 1) return;
    isAnimating = true;

    const prevS = currentSpread - 1;
    const prevRight = spreadRightPage(prevS);
    const prevLeft = spreadLeftPage(prevS);

    // Flip page starts on the left, flips right to reveal previous right page.
    // Front (visible on left before flip): current left page
    // Back (revealed on right after flip): previous right page
    flipFront.innerHTML = leftPage.innerHTML;
    flipBack.innerHTML = getPageHTML(prevRight);

    // Set pages underneath
    leftPage.innerHTML = getPageHTML(prevLeft);
    rightPage.innerHTML = getPageHTML(prevRight);

    flipPage.style.display = "block";
    flipPage.offsetHeight;
    flipPage.classList.add("flip-backward");

    setTimeout(() => {
        flipPage.classList.remove("flip-backward");
        flipPage.style.display = "none";
        currentSpread = prevS;
        isAnimating = false;
        updatePageDisplay();
    }, 600);
}

// ─── Jump to a page ───
function goToPage(pg) {
    if (isAnimating) return;
    const spread = pageToSpread(pg);
    if (spread < 1 || spread > maxSpread()) return;
    currentSpread = spread;
    renderSpread(spread);
}

// ─── Build page HTML ───
function getPageHTML(pageNum) {
    const cacheKey = `${pageNum}_${showTransliteration ? 'tr' : 'ar'}`;
    if (pageContentCache[cacheKey]) return pageContentCache[cacheKey];

    if (pageNum === 0) return coverHTML();

    if (showTransliteration) {
        return buildTranslitPageHTML(pageNum);
    }

    return buildArabicPageHTML(pageNum);
}

function buildArabicPageHTML(pageNum) {
    const cacheKey = `${pageNum}_ar`;
    if (pageContentCache[cacheKey]) return pageContentCache[cacheKey];

    const ayahs = arabicPagesData[pageNum - 1];
    if (!ayahs || ayahs.length === 0) {
        return `<div class="page-inner"><div class="ayah-text-area"></div><div class="page-number">${pageNum}</div></div>`;
    }

    let contentHTML = '';
    let lastSurah = null;

    for (const ayah of ayahs) {
        if (ayah.surahNumber !== lastSurah && ayah.numberInSurah === 1) {
            if (lastSurah !== null) contentHTML += `</div>`;
            contentHTML += `<div class="surah-header"><div class="surah-name">${ayah.surahName}</div></div>`;
            if (ayah.surahNumber !== 1 && ayah.surahNumber !== 9) {
                contentHTML += `<div class="bismillah">بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ</div>`;
            }
            lastSurah = ayah.surahNumber;
            contentHTML += `<div class="ayah-text-area">`;
        } else if (lastSurah === null) {
            lastSurah = ayah.surahNumber;
            contentHTML += `<div class="ayah-text-area">`;
        } else if (ayah.surahNumber !== lastSurah) {
            lastSurah = ayah.surahNumber;
        }

        const words = ayah.text.trim().split(/\s+/);
        const wordSpans = words.map(w => `<span class="quran-word">${w}</span>`).join(' ');
        contentHTML += `<span class="ayah">${wordSpans}</span> <span class="ayah-number">${ayah.numberInSurah}</span> `;
    }
    contentHTML += `</div>`;

    const html = `<div class="page-inner">${contentHTML}<div class="page-number">${pageNum}</div></div>`;
    pageContentCache[cacheKey] = html;
    return html;
}

// ─── Build a single transliteration page from pre-paginated data ───
function buildTranslitPageHTML(pageNum) {
    const cacheKey = `${pageNum}_tr`;
    if (pageContentCache[cacheKey]) return pageContentCache[cacheKey];

    const items = translitPagesData[pageNum - 1];
    if (!items || items.length === 0) {
        return `<div class="page-inner translit-mode"><div class="ayah-text-area"></div><div class="page-number">${pageNum}</div></div>`;
    }

    const html = buildTranslitHTML(items, pageNum);
    pageContentCache[cacheKey] = html;
    return html;
}

// ─── Shared helper: build HTML from a list of {arabic, translit} items ───
function buildTranslitHTML(items, pageNum) {
    let contentHTML = '';
    let lastSurah = null;

    for (const item of items) {
        const ayah = item.arabic;
        const tAyah = item.translit;

        if (ayah.surahNumber !== lastSurah && ayah.numberInSurah === 1) {
            if (lastSurah !== null) contentHTML += `</div>`;
            const engName = tAyah.surahEnglishName || ayah.surahEnglishName;
            contentHTML += `<div class="surah-header"><div class="surah-name translit-surah-name">${engName}</div></div>`;
            if (ayah.surahNumber !== 1 && ayah.surahNumber !== 9) {
                contentHTML += `<div class="bismillah translit-bismillah">Bismillahir Rahmanir Raheem</div>`;
            }
            lastSurah = ayah.surahNumber;
            contentHTML += `<div class="ayah-text-area">`;
        } else if (lastSurah === null) {
            lastSurah = ayah.surahNumber;
            contentHTML += `<div class="ayah-text-area">`;
        } else if (ayah.surahNumber !== lastSurah) {
            lastSurah = ayah.surahNumber;
        }

        const arabicWords = ayah.text.trim().split(/\s+/);
        const translitWords = tAyah.text.trim().split(/\s+/);
        const wordSpans = translitWords.map((tw, wi) => {
            const arabicW = arabicWords[wi] || '';
            return `<span class="quran-word" data-arabic="${escapeAttr(arabicW)}">${tw}</span>`;
        }).join(' ');
        contentHTML += `<span class="ayah ayah-translit">${wordSpans}</span> <span class="ayah-number">${ayah.numberInSurah}</span> `;
    }
    contentHTML += `</div>`;

    return `<div class="page-inner translit-mode">${contentHTML}<div class="page-number">${pageNum}</div></div>`;
}

function escapeAttr(str) {
    return str.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function coverHTML() {
    return `
        <div class="page-inner cover-inner">
            <div class="cover-ornament"></div>
            <div class="cover-title">القرآن الكريم</div>
            <div class="cover-ornament"></div>
            <div class="cover-subtitle">THE HOLY QURAN</div>
            <div class="cover-ornament"></div>
        </div>`;
}

function endPageHTML() {
    return `
        <div class="page-inner">
            <div class="ayah-text-area" style="display:flex;align-items:center;justify-content:center;">
                <span class="ayah" style="font-size:1.8rem;color:var(--green-deep);">صدق الله العظيم</span>
            </div>
        </div>`;
}

// ─── Display ───
function updatePageDisplay() {
    const rp = spreadRightPage(currentSpread);
    const lp = spreadLeftPage(currentSpread);
    const tp = effectiveTotalPages();
    pageNumEl.textContent = `${rp}-${Math.min(lp, tp)}`;
}

// ─── Controls ───
// In the mushaf: right side = lower page numbers.
// "Next" = higher page numbers = flip the right page over to the left
prevBtn.addEventListener("click", flipBackward);
nextBtn.addEventListener("click", flipForward);

document.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") flipForward();
    else if (e.key === "ArrowRight") flipBackward();
});

// Touch swipe
let touchStartX = 0;
let touchStartY = 0;
document.addEventListener("touchstart", (e) => {
    touchStartX = e.changedTouches[0].screenX;
    touchStartY = e.changedTouches[0].screenY;
}, { passive: true });

document.addEventListener("touchend", (e) => {
    const dx = e.changedTouches[0].screenX - touchStartX;
    const dy = e.changedTouches[0].screenY - touchStartY;
    if (Math.abs(dx) < 50 || Math.abs(dy) > Math.abs(dx)) return;
    if (dx < 0) flipForward();
    else flipBackward();
}, { passive: true });

// Click on halves of book
bookEl.addEventListener("click", (e) => {
    if (e.target.closest(".nav-btn") || e.target.closest("select")) return;
    const rect = bookEl.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    if (clickX > rect.width / 2) flipBackward();
    else flipForward();
});

// ─── Loader ───
function hideLoader() {
    loader.classList.add("hidden");
    setTimeout(() => loader.style.display = "none", 500);
}

// ─── Read-Aloud: Speech Recognition ───

const micBtn = document.getElementById("micBtn");
const micLabel = document.getElementById("micLabel");

// Strip Arabic diacritics (tashkeel) for matching
function stripTashkeel(str) {
    return str.replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7\u06E8\u06EA-\u06ED]/g, '')
              .replace(/\u0671/g, '\u0627')  // alef wasla → alef
              .trim();
}

// Deep normalize: strip tashkeel + unify letter forms for robust comparison
function normalizeArabic(str) {
    return stripTashkeel(str)
        .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')  // all alef forms → bare alef
        .replace(/\u0629/g, '\u0647')                        // taa marbuta → haa
        .replace(/\u0649/g, '\u064A')                        // alef maqsura → yaa
        .replace(/\u0640/g, '')                              // remove tatweel
        .replace(/\s+/g, ' ')
        .trim();
}

function startListening() {
    // Prefer webkitSpeechRecognition (Google's service — works reliably on Edge+Chrome)
    const SR = window.webkitSpeechRecognition || window.SpeechRecognition;
    if (!SR) {
        alert("Speech recognition is not supported in your browser.");
        return;
    }

    recognition = new SR();
    recognition.lang = "ar-SA";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onresult = handleSpeechResult;
    recognition.onerror = (e) => {
        if (e.error === "not-allowed") stopListening();
    };
    recognition.onend = () => {
        if (isListening) {
            try { recognition.start(); } catch (_) {}
        }
    };

    isListening = true;
    micBtn.classList.add("listening");
    micLabel.textContent = "Listening...";

    const rp = spreadRightPage(currentSpread);
    beginReadingPage(rp);

    recognition.start();
}

function stopListening() {
    isListening = false;
    micBtn.classList.remove("listening");
    micLabel.textContent = "Read Aloud";

    if (recognition) {
        try { recognition.stop(); } catch (_) {}
    }

    clearHighlights();
    readingPage = null;
    pageWords = [];
    currentWordIndex = 0;
    processedWordCount = 0;
}

function beginReadingPage(pageNum) {
    clearHighlights();
    readingPage = pageNum;
    currentWordIndex = 0;
    processedWordCount = 0;

    const panel = getPagePanel(pageNum);
    if (!panel) return;

    panel.classList.add("reading-active");
    pageWords = Array.from(panel.querySelectorAll(".quran-word"));

    if (pageWords.length > 0) {
        pageWords[0].classList.add("word-current");
    }
}

function getPagePanel(pageNum) {
    const rp = spreadRightPage(currentSpread);
    const lp = spreadLeftPage(currentSpread);
    if (pageNum === rp) return rightPage;
    if (pageNum === lp) return leftPage;
    return null;
}

function clearHighlights() {
    document.querySelectorAll(".quran-word.word-highlighted, .quran-word.word-current").forEach(el => {
        el.classList.remove("word-highlighted", "word-current");
    });
    document.querySelectorAll(".page-panel.reading-active").forEach(el => {
        el.classList.remove("reading-active");
    });
}

function handleSpeechResult(event) {
    if (!isListening || pageWords.length === 0) return;

    for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0].transcript;  // only use first alternative
        const spokenWords = normalizeArabic(transcript).split(/\s+/).filter(w => w.length > 0);

        if (result.isFinal) {
            // Final result: process all words, then reset counter for next utterance
            for (let w = processedWordCount; w < spokenWords.length; w++) {
                tryMatchWord(spokenWords[w]);
            }
            processedWordCount = 0;
        } else {
            // Interim result: only process NEW words (beyond what we already processed)
            for (let w = processedWordCount; w < spokenWords.length; w++) {
                if (tryMatchWord(spokenWords[w])) {
                    processedWordCount = w + 1;
                }
            }
        }
    }
}

function tryMatchWord(spokenWord) {
    if (currentWordIndex >= pageWords.length) return false;

    const spokenNorm = normalizeArabic(spokenWord);
    if (!spokenNorm) return false;

    // Only look ahead by 2 words max (to handle minor recognition gaps)
    const lookAhead = Math.min(currentWordIndex + 2, pageWords.length);

    for (let i = currentWordIndex; i < lookAhead; i++) {
        const rawWord = pageWords[i].dataset.arabic || pageWords[i].textContent;
        const displayedWord = normalizeArabic(rawWord);

        if (wordsMatch(spokenNorm, displayedWord)) {
            // Highlight matched word and any skipped words before it
            for (let j = currentWordIndex; j <= i; j++) {
                pageWords[j].classList.remove("word-current");
                pageWords[j].classList.add("word-highlighted");
            }

            currentWordIndex = i + 1;

            if (currentWordIndex < pageWords.length) {
                pageWords[currentWordIndex].classList.add("word-current");
            }

            if (currentWordIndex >= pageWords.length) {
                onPageFinished();
            }
            return true;
        }
    }
    return false;
}

function wordsMatch(spoken, displayed) {
    if (!spoken || !displayed) return false;

    // Exact match
    if (spoken === displayed) return true;

    // Use Levenshtein distance — allow proportional edits
    const maxLen = Math.max(spoken.length, displayed.length);
    if (maxLen === 0) return false;

    const dist = levenshtein(spoken, displayed);
    const similarity = 1 - (dist / maxLen);

    // For short words (1-2 chars), require exact match
    if (maxLen <= 2) return dist === 0;

    // For medium words (3-4 chars), require high similarity
    if (maxLen <= 4) return similarity >= 0.75;

    // For longer words, allow more flexibility
    return similarity >= 0.6;
}


// Levenshtein distance
function levenshtein(a, b) {
    const m = a.length, n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            dp[i][j] = a[i - 1] === b[j - 1]
                ? dp[i - 1][j - 1]
                : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
        }
    }
    return dp[m][n];
}

function onPageFinished() {
    const rp = spreadRightPage(currentSpread);
    const lp = spreadLeftPage(currentSpread);

    if (readingPage === rp && lp <= effectiveTotalPages()) {
        // Finished the right page, move to left page
        setTimeout(() => beginReadingPage(lp), 500);
    } else {
        // Finished both pages (or this is the last page) — auto-turn
        setTimeout(() => {
            if (currentSpread < maxSpread()) {
                flipForward();
                // After flip animation, start reading the new right page
                setTimeout(() => {
                    if (isListening) {
                        const newRight = spreadRightPage(currentSpread);
                        beginReadingPage(newRight);
                    }
                }, 700);
            } else {
                // Reached the end of the Quran
                stopListening();
            }
        }, 800);
    }
}

micBtn.addEventListener("click", () => {
    if (isListening) stopListening();
    else startListening();
});

// ─── Arabic Pagination ───
function paginateArabic() {
    if (arabicPaginated) return;

    // Arabic text is more compact than transliteration
    // ~10-12 lines per page, Arabic chars are narrower, ~60 chars/line ≈ ~650 chars
    const CHARS_PER_PAGE = 600;
    const HEADER_COST = 140;

    arabicPagesData = [];
    let idx = 0;

    while (idx < allAyahsOrdered.length) {
        let budget = CHARS_PER_PAGE;
        let pageAyahs = [];

        while (idx < allAyahsOrdered.length && budget > 0) {
            const ayah = allAyahsOrdered[idx].arabic;
            let cost = ayah.text.length;

            if (ayah.numberInSurah === 1) {
                cost += HEADER_COST;
            }

            if (pageAyahs.length > 0 && cost > budget) break;

            pageAyahs.push(ayah);
            budget -= cost;
            idx++;
        }

        if (pageAyahs.length === 0 && idx < allAyahsOrdered.length) {
            pageAyahs.push(allAyahsOrdered[idx].arabic);
            idx++;
        }

        arabicPagesData.push(pageAyahs);
    }

    arabicTotalPages = arabicPagesData.length;
    arabicPaginated = true;
}

// ─── Transliteration Pagination ───
function paginateTransliteration() {
    if (translitPaginated) return;

    // Estimate page capacity based on page dimensions
    // Page panel: ~370px wide, ~560px tall, padding ~40px top/bottom, ~24px sides
    // Usable: ~322px wide × ~500px tall
    // At ~16px base font, 1.15em ayah size ≈ 18px, line-height 2.15 ≈ 39px per line
    // ~12-13 lines per page, ~45 chars per line ≈ ~540 chars per page
    // Surah header + bismillah takes ~3 lines worth of space (~135 chars budget)
    const CHARS_PER_PAGE = 350;
    const HEADER_COST = 130;  // chars budget for a surah header + bismillah

    translitPagesData = [];
    let idx = 0;

    while (idx < allAyahsOrdered.length) {
        let budget = CHARS_PER_PAGE;
        let pageItems = [];

        while (idx < allAyahsOrdered.length && budget > 0) {
            const item = allAyahsOrdered[idx];
            const ayah = item.arabic;
            const tAyah = item.translit;

            let cost = tAyah.text.length;

            // Account for surah header if this is the first ayah of a surah
            if (ayah.numberInSurah === 1) {
                cost += HEADER_COST;
            }

            // If this ayah won't fit and we already have items, break to next page
            if (pageItems.length > 0 && cost > budget) break;

            pageItems.push(item);
            budget -= cost;
            idx++;
        }

        if (pageItems.length === 0 && idx < allAyahsOrdered.length) {
            // Safety: always add at least one ayah
            pageItems.push(allAyahsOrdered[idx]);
            idx++;
        }

        translitPagesData.push(pageItems);
    }

    translitTotalPages = translitPagesData.length;
    translitPaginated = true;
}

// ─── Transliteration Toggle ───
const translitToggle = document.getElementById("translitToggle");
const translitLabel = document.getElementById("translitLabel");

translitToggle.addEventListener("click", () => {
    if (isListening) stopListening();

    showTransliteration = !showTransliteration;
    translitToggle.classList.toggle("active", showTransliteration);
    translitLabel.textContent = showTransliteration ? "Arabic Script" : "Transliteration";

    if (showTransliteration && !translitPaginated) {
        paginateTransliteration();
    }

    // Clear cache and reset to page 1 when switching modes
    pageContentCache = {};
    currentSpread = 1;
    renderSpread(currentSpread);
});

// Clear the page content cache so words get wrapped in spans
pageContentCache = {};

// ─── Start ───
init();
