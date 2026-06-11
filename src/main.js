import { Actor, log } from 'apify';
import { Dataset, PlaywrightCrawler } from 'crawlee';
import { firefox } from 'playwright';

const DEFAULT_RESULTS_WANTED = 20;
const DEFAULT_MAX_PAGES = 1;
const USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:147.0) Gecko/20100101 Firefox/147.0',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 15.7; rv:147.0) Gecko/20100101 Firefox/147.0',
    'Mozilla/5.0 (X11; Linux x86_64; rv:147.0) Gecko/20100101 Firefox/147.0',
];

await Actor.init();

function getRandomUserAgent() {
    return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

function ensureArray(value) {
    if (!value) return [];
    if (Array.isArray(value)) return value;
    return [value];
}

function normalizeInputUrls(input) {
    const collected = [
        ...ensureArray(input.urls),
        ...ensureArray(input.startUrls),
        input.startUrl,
        input.url,
    ].filter(Boolean);

    if (!collected.length) {
        throw new Error('Missing required input. Provide at least one RepVue URL in "urls".');
    }

    return collected.map((entry) => {
        if (typeof entry === 'string') return entry.trim();
        if (entry && typeof entry.url === 'string') return entry.url.trim();
        throw new Error(`Unsupported URL entry: ${JSON.stringify(entry)}`);
    });
}

function normalizeRepvueUrl(rawUrl) {
    let parsed;

    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error(`Invalid URL: ${rawUrl}`);
    }

    if (!/repvue\.com$/i.test(parsed.hostname)) {
        throw new Error(`Unsupported domain: ${rawUrl}`);
    }

    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2 || parts[0] !== 'companies') {
        throw new Error(`Unsupported RepVue URL format: ${rawUrl}`);
    }

    const companySlug = parts[1];
    const isReviewList = parts[2] === 'reviews';
    const reviewSlug = isReviewList && parts[3] ? parts[3] : null;

    return {
        companySlug,
        reviewSlug,
        sourceUrl: rawUrl,
        targetUrl: `https://www.repvue.com/companies/${companySlug}/reviews`,
    };
}

function cleanupValue(value) {
    if (Array.isArray(value)) {
        const cleanedArray = value
            .map((item) => cleanupValue(item))
            .filter((item) => item !== undefined);
        return cleanedArray.length ? cleanedArray : undefined;
    }

    if (value && typeof value === 'object') {
        const cleanedObject = Object.fromEntries(
            Object.entries(value)
                .map(([key, nestedValue]) => [key, cleanupValue(nestedValue)])
                .filter(([, nestedValue]) => nestedValue !== undefined),
        );
        return Object.keys(cleanedObject).length ? cleanedObject : undefined;
    }

    if (value === null || value === undefined || value === '') return undefined;
    return value;
}

function buildReviewRecord({ company, review, requestInfo }) {
    const record = {
        input_url: requestInfo.sourceUrl,
        source_url: requestInfo.targetUrl,
        company_id: company.id,
        company_slug: company.slug,
        company_name: company.name,
        company_industry: company.industry,
        company_description: company.description,
        company_website: company.website,
        company_careers_url: company.careers_url,
        company_average_rating: company.average_rating,
        company_repvue_score: company.repvue_score,
        company_ratings_count: company.ratings_count,
        company_verified_ratings_count: company.verified_ratings_count,
        company_verified_ratings_percent: company.verified_ratings_percent,
        company_quota_attainment: company.quota_attainment,
        company_active_jobs_count: company.active_jobs_count,
        company_funding_source: company.funding_source,
        company_size: company.size,
        company_has_reviews: company.has_reviews,
        company_has_active_jobs: company.has_active_jobs,
        company_published_status: company.published_status,
        review_id: review.id,
        review_slug: review.slug,
        review_url: `https://www.repvue.com/companies/${company.slug}/reviews/${review.slug}`,
        review_body: review.body,
        review_created_at: review.created_at,
        review_avatar_color: review.avatar_color,
        review_pinned: review.pinned,
        review_upvotes: review.upvotes,
        reviewer_role_tag: review.reviewer_role_tag,
        reviewer_location_tag: review.reviewer_location_tag,
        rating_verified: review.rating_verified,
        rating_average_metric_rating: review.rating?.average_metric_rating,
        rating_created_at: review.rating?.created_at,
        rating_type: review.rating?.type,
        rating_user_color: review.rating?.user_color,
        rating_user_status: review.rating?.user_status,
        followup_question: review.followup_question,
        followup_answer: review.followup_answer,
        response: review.response,
        prompt_category: review.prompt?.category,
        prompt_value: review.prompt?.value,
        prompt_change: review.prompt?.change,
        content_categories: review.content_categories?.map((entry) => entry.category),
    };

    return cleanupValue(record);
}

async function extractRepvuePayload(page, requestInfo) {
    return page.evaluate((context) => {
        function extractJsonBlock(text, marker, openChar, closeChar) {
            const start = text.indexOf(marker);
            if (start < 0) return null;

            let depth = 0;
            let inString = false;
            let escaped = false;
            let end = -1;

            for (let i = start + marker.length - 1; i < text.length; i++) {
                const char = text[i];

                if (escaped) {
                    escaped = false;
                    continue;
                }

                if (char === '\\') {
                    escaped = true;
                    continue;
                }

                if (char === '"') {
                    inString = !inString;
                    continue;
                }

                if (inString) continue;

                if (char === openChar) depth++;
                if (char === closeChar) depth--;

                if (depth === 0 && char === closeChar) {
                    end = i;
                    break;
                }
            }

            if (end === -1) return null;
            return text.slice(start + marker.length - 1, end + 1);
        }

        const pushed = [];
        for (const script of Array.from(document.scripts)) {
            const text = script.textContent || '';
            if (!text.includes('self.__next_f.push')) continue;

            try {
                // RepVue serializes the Flight payload as executable push calls.
                // Replaying them into a local array yields the structured data without DOM scraping.
                // eslint-disable-next-line no-new-func
                new Function('self', text)({
                    __next_f: {
                        push: (value) => pushed.push(value),
                    },
                });
            } catch {
                // Ignore unrelated inline scripts.
            }
        }

        const joined = pushed
            .filter((value) => Array.isArray(value) && typeof value[1] === 'string')
            .map((value) => value[1])
            .join('');

        const reviewsText = extractJsonBlock(joined, '"reviews":[', '[', ']');
        const companyText = extractJsonBlock(joined, '"company":{', '{', '}');

        if (!reviewsText || !companyText) {
            return {
                ok: false,
                title: document.title,
                scriptCount: document.scripts.length,
            };
        }

        const reviews = JSON.parse(reviewsText);
        const company = JSON.parse(companyText);
        const filteredReviews = context.reviewSlug
            ? reviews.filter((review) => review.slug === context.reviewSlug)
            : reviews;

        return {
            ok: true,
            company,
            reviews: filteredReviews,
            pageTitle: document.title,
        };
    }, requestInfo);
}

async function maybeAcceptCookies(page) {
    const acknowledgeButton = page.getByRole('button', { name: /acknowledge|accept cookies/i }).first();
    try {
        if (await acknowledgeButton.isVisible({ timeout: 1000 })) {
            await acknowledgeButton.click({ timeout: 3000 });
        }
    } catch {
        // Cookie banner is optional and not required for extraction.
    }
}

async function detectReviewWall(page) {
    const bannerText = await page
        .locator('text=/Read\\s+\\d+\\s+more reviews?/i')
        .first()
        .textContent()
        .catch(() => null);

    const bannerMatch = bannerText?.match(/Read\s+(\d+)\s+more reviews?/i);
    if (bannerMatch) return Number(bannerMatch[1]);

    return page.evaluate(() => {
        const candidates = [
            document.body?.innerText || '',
            document.body?.textContent || '',
            ...Array.from(document.querySelectorAll('*')).map((element) => element.textContent || ''),
        ];

        for (const text of candidates) {
            const match = text.match(/Read\s+(\d+)\s+more reviews?/i);
            if (match) return Number(match[1]);
        }

        return 0;
    });
}

let runSucceeded = false;

try {
    const input = (await Actor.getInput()) || {};
    const rawUrls = normalizeInputUrls(input);
    const normalizedTargets = rawUrls.map(normalizeRepvueUrl);
    const resultsWantedRaw = input.results_wanted ?? input.resultsWanted;
    const maxPagesRaw = input.max_pages ?? input.maxPages;
    const resultsWanted = Number.isFinite(Number(resultsWantedRaw))
        ? Math.max(1, Number(resultsWantedRaw))
        : DEFAULT_RESULTS_WANTED;
    const maxPages = Number.isFinite(Number(maxPagesRaw))
        ? Math.max(1, Number(maxPagesRaw))
        : DEFAULT_MAX_PAGES;
    const proxyConfiguration = input.proxyConfiguration
        ? await Actor.createProxyConfiguration(input.proxyConfiguration)
        : undefined;

    if (maxPages > 1) {
        log.info('RepVue currently exposes one public review payload per URL. "max_pages" is accepted as a forward-compatible safety cap.');
    }

    const seenReviewSlugs = new Set();
    const lockedReviewCounts = [];
    let savedCount = 0;

    const crawler = new PlaywrightCrawler({
        launchContext: {
            launcher: firefox,
            launchOptions: {
                headless: true,
            },
            userAgent: getRandomUserAgent(),
        },
        proxyConfiguration,
        maxConcurrency: 1,
        maxRequestRetries: 2,
        navigationTimeoutSecs: 45,
        requestHandlerTimeoutSecs: 90,
        async requestHandler({ page, request }) {
            if (savedCount >= resultsWanted) return;

            await maybeAcceptCookies(page);
            await page.waitForLoadState('domcontentloaded');
            await page.waitForFunction(
                () => Array.from(document.scripts).some((script) => {
                    const text = script.textContent || '';
                    return text.includes('average_metric_rating') || text.includes('company_name');
                }),
                { timeout: 30000 },
            );

            const extracted = await extractRepvuePayload(page, request.userData);
            if (!extracted.ok) {
                throw new Error(`RepVue payload not found for ${request.url}. Title: ${extracted.title || extracted.pageTitle || 'unknown'}`);
            }

            const lockedReviews = await detectReviewWall(page);
            if (lockedReviews > 0) {
                lockedReviewCounts.push({
                    url: request.userData.targetUrl,
                    lockedReviews,
                });
                log.warning(`RepVue is gating ${lockedReviews} additional reviews behind unlock wall for ${request.userData.targetUrl}`);
            }

            if (!request.userData.reviewSlug) {
                log.info(`RepVue exposed ${extracted.reviews.length} public reviews for ${request.userData.targetUrl}`);
            }

            const items = [];
            for (const review of extracted.reviews) {
                if (savedCount >= resultsWanted) break;
                if (!review?.slug || seenReviewSlugs.has(review.slug)) continue;

                const record = buildReviewRecord({
                    company: extracted.company,
                    review,
                    requestInfo: request.userData,
                });

                if (record) {
                    seenReviewSlugs.add(review.slug);
                    items.push(record);
                    savedCount++;
                }
            }

            if (items.length) {
                await Dataset.pushData(items);
                log.info(`Saved ${items.length} reviews from ${request.userData.targetUrl}. Total: ${savedCount}/${resultsWanted}`);
            } else {
                log.warning(`No new reviews were saved for ${request.userData.targetUrl}`);
            }
        },
        failedRequestHandler({ request }, error) {
            log.error(`Failed to process ${request.url}: ${error.message}`);
        },
    });

    const startRequests = normalizedTargets.map((target) => ({
        url: target.targetUrl,
        userData: target,
    }));

    await crawler.run(startRequests);

    if (savedCount === 0) {
        throw new Error('The actor finished without extracting any reviews.');
    }

    if (savedCount < resultsWanted) {
        const totalLockedReviews = lockedReviewCounts.reduce((sum, entry) => sum + entry.lockedReviews, 0);
        if (totalLockedReviews > 0) {
            const wallSummary = lockedReviewCounts
                .map((entry) => `${entry.url} (${entry.lockedReviews} locked)`)
                .join(', ');
            const warningMessage = `Saved ${savedCount}/${resultsWanted} reviews. Additional reviews are locked behind RepVue's unlock wall: ${wallSummary}.`;
            log.warning(warningMessage);
            await Actor.setStatusMessage(warningMessage);
        }
    }

    log.info(`Extraction complete. Saved ${savedCount} review records.`);
    runSucceeded = true;
} catch (error) {
    log.error(error.message);
    await Actor.fail(error.message);
    throw error;
} finally {
    if (runSucceeded) {
    await Actor.exit();
    }
}
