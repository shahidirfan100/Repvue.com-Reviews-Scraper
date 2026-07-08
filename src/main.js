import { Actor, log } from 'apify';
import { gotScraping } from 'got-scraping';

const DEFAULT_RESULTS_WANTED = 20;

await Actor.init();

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

function parseFlightPayload(html) {
    const regex = /self\.__next_f\.push\(\[.*?\]\)/gs;
    const matches = html.matchAll(regex);
    const pushed = [];

    for (const match of matches) {
        try {
            const str = match[0].substring('self.__next_f.push('.length, match[0].length - 1);
            const value = JSON.parse(str);
            pushed.push(value);
        } catch {
            // Skip malformed push calls
        }
    }

    const joined = pushed
        .filter((v) => Array.isArray(v) && typeof v[1] === 'string')
        .map((v) => v[1])
        .join('');

    const reviewsText = extractJsonBlock(joined, '"reviews":[', '[', ']');
    const companyText = extractJsonBlock(joined, '"company":{', '{', '}');

    if (!reviewsText || !companyText) {
        return { ok: false };
    }

    const reviews = JSON.parse(reviewsText);
    const company = JSON.parse(companyText);

    return { ok: true, company, reviews };
}

async function fetchRepvuePage(targetUrl, proxyUrl) {
    const MAX_RETRIES = 3;
    let lastError;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
            const response = await gotScraping({
                url: targetUrl,
                proxyUrl,
                headerGeneratorOptions: {
                    browsers: [{ name: 'firefox', minVersion: 120 }],
                    devices: ['desktop'],
                    operatingSystems: ['windows'],
                },
                timeout: { request: 30000 },
            });

            if (response.statusCode === 429) {
                if (attempt < MAX_RETRIES) {
                    const delay = Math.min(5000 * attempt, 15000);
                    log.warning(`Rate limited (429) on ${targetUrl}. Retrying in ${delay}ms (attempt ${attempt}/${MAX_RETRIES})`);
                    await new Promise((resolve) => { setTimeout(resolve, delay); });
                    continue;
                }
                throw new Error(`HTTP 429 for ${targetUrl} after ${MAX_RETRIES} attempts`);
            }

            if (response.statusCode !== 200) {
                throw new Error(`HTTP ${response.statusCode} for ${targetUrl}`);
            }

            if (response.body.includes('Vercel Security')) {
                if (attempt < MAX_RETRIES) {
                    const delay = Math.min(5000 * attempt, 15000);
                    log.warning(`Vercel challenge on ${targetUrl}. Retrying in ${delay}ms (attempt ${attempt}/${MAX_RETRIES})`);
                    await new Promise((resolve) => { setTimeout(resolve, delay); });
                    continue;
                }
                throw new Error(`Vercel security challenge blocked access to ${targetUrl} after ${MAX_RETRIES} attempts`);
            }

            const payload = parseFlightPayload(response.body);

            if (!payload.ok) {
                throw new Error(`RepVue Flight payload not found in ${targetUrl}. Page length: ${response.body.length}`);
            }

            return payload;
        } catch (err) {
            lastError = err;
            if (attempt < MAX_RETRIES && !err.message.includes('after ')) {
                const delay = Math.min(5000 * attempt, 15000);
                log.warning(`Attempt ${attempt}/${MAX_RETRIES} failed for ${targetUrl}: ${err.message}. Retrying in ${delay}ms`);
                await new Promise((resolve) => { setTimeout(resolve, delay); });
            }
        }
    }

    throw lastError;
}

let runSucceeded = false;

try {
    const input = (await Actor.getInput()) || {};
    const rawUrls = normalizeInputUrls(input);
    const normalizedTargets = rawUrls.map(normalizeRepvueUrl);
    const resultsWantedRaw = input.results_wanted ?? input.resultsWanted;
    const resultsWanted = Number.isFinite(Number(resultsWantedRaw))
        ? Math.max(1, Number(resultsWantedRaw))
        : DEFAULT_RESULTS_WANTED;
    const proxyConfiguration = input.proxyConfiguration
        ? await Actor.createProxyConfiguration(input.proxyConfiguration)
        : undefined;

    const seenReviewSlugs = new Set();
    let savedCount = 0;

    for (const target of normalizedTargets) {
        if (savedCount >= resultsWanted) break;

        log.info(`Fetching reviews from ${target.targetUrl}`);

        const proxyUrl = proxyConfiguration
            ? await proxyConfiguration.newUrl()
            : undefined;

        const payload = await fetchRepvuePage(target.targetUrl, proxyUrl);

        if (target.reviewSlug) {
            payload.reviews = payload.reviews.filter(
                (review) => review.slug === target.reviewSlug,
            );
        }

        log.info(
            `RepVue exposed ${payload.reviews.length} reviews for ${target.targetUrl}`,
        );

        const items = [];

        for (const review of payload.reviews) {
            if (savedCount >= resultsWanted) break;
            if (!review?.slug || seenReviewSlugs.has(review.slug)) continue;

            const record = buildReviewRecord({
                company: payload.company,
                review,
                requestInfo: target,
            });

            if (record) {
                seenReviewSlugs.add(review.slug);
                items.push(record);
                savedCount++;
            }
        }

        if (items.length) {
            await Actor.pushData(items);
            log.info(
                `Saved ${items.length} reviews from ${target.targetUrl}. Total: ${savedCount}/${resultsWanted}`,
            );
        } else {
            log.warning(`No new reviews were saved for ${target.targetUrl}`);
        }
    }

    if (savedCount === 0) {
        throw new Error('The actor finished without extracting any reviews.');
    }

    log.info(`Extraction complete. Saved ${savedCount} review records.`);
    runSucceeded = true;
} catch (error) {
    log.error(error.message);
    await Actor.fail(error.message);
} finally {
    if (runSucceeded) {
        await Actor.exit();
    }
}
