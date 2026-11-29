import { Actor, log } from 'apify';
import { Impit } from 'impit';

const DEFAULT_RESULTS_WANTED = 20;
const API_BASE = 'https://api.repvue.com/api';
const API_RETRIES = 3;
const BATCH_SIZE = 25;

await Actor.init();

const client = new Impit({ browser: 'chrome', timeout: 20000 });

async function apiGet(path) {
    const url = `${API_BASE}${path}`;

    for (let attempt = 1; ; attempt++) {
        const response = await client.fetch(url);

        if (response.ok) {
            try {
                return await response.json();
            } catch {
                throw new Error(`RepVue API returned invalid JSON for ${url}`);
            }
        }

        // 429 is the only retryable status; everything else is a contract error.
        if (response.status !== 429 || attempt >= API_RETRIES) {
            throw new Error(`RepVue API returned ${response.status} for ${url}`);
        }

        const retryAfterMs = Number(response.headers.get('retry-after')) * 1000 || attempt * 2000;
        log.warning(`Rate limited (429) on ${url}. Retrying in ${retryAfterMs} ms.`);
        await new Promise((resolve) => {
            setTimeout(resolve, Math.min(retryAfterMs, 10000));
        });
    }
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

let runSucceeded = false;

try {
    const input = (await Actor.getInput()) || {};
    const rawUrls = normalizeInputUrls(input);
    const normalizedTargets = rawUrls.map(normalizeRepvueUrl);
    const resultsWantedRaw = input.results_wanted ?? input.resultsWanted;
    const resultsWanted = Number.isFinite(Number(resultsWantedRaw))
        ? Math.max(1, Number(resultsWantedRaw))
        : DEFAULT_RESULTS_WANTED;

    const seenReviewSlugs = new Set();
    let savedCount = 0;

    for (const target of normalizedTargets) {
        if (savedCount >= resultsWanted) break;

        const slug = target.companySlug;

        const company = await apiGet(`/companies/${encodeURIComponent(slug)}`);

        // The public reviews list is capped at 3 records and ignores page/per_page for
        // anonymous callers, so it is only used as a seed. Each review detail returns
        // three related reviews, which lets us walk the full review set.
        const queue = [];
        const queued = new Set();

        const enqueue = (reviewSlug) => {
            if (!reviewSlug || queued.has(reviewSlug) || seenReviewSlugs.has(reviewSlug)) return;
            queued.add(reviewSlug);
            queue.push(reviewSlug);
        };

        if (target.reviewSlug) {
            log.info(`Fetching review ${target.reviewSlug} for ${slug}`);
            enqueue(target.reviewSlug);
        } else {
            log.info(`Fetching reviews for ${slug}`);
            const list = await apiGet(`/companies/${encodeURIComponent(slug)}/reviews`);
            const totalAvailable = list.meta?.total_count ?? (list.reviews || []).length;
            log.info(`Found ${totalAvailable} total reviews for ${slug}`);
            for (const review of list.reviews || []) enqueue(review.slug);
        }

        const maxDetailRequests = resultsWanted * 2 + 10;
        let detailRequests = 0;
        let batch = [];

        while (queue.length && savedCount < resultsWanted && detailRequests < maxDetailRequests) {
            const reviewSlug = queue.shift();
            if (seenReviewSlugs.has(reviewSlug)) continue;

            detailRequests++;
            let detail;
            try {
                detail = await apiGet(
                    `/companies/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewSlug)}`,
                );
            } catch (error) {
                // One bad review must not kill the whole run.
                log.warning(`Skipping review ${reviewSlug}: ${error.message}`);
                continue;
            }

            if (!detail?.slug) continue;

            const record = buildReviewRecord({ company, review: detail, requestInfo: target });
            seenReviewSlugs.add(detail.slug);
            batch.push(record);
            savedCount++;

            for (const related of detail.extra_reviews || []) enqueue(related.slug);

            if (batch.length >= BATCH_SIZE || savedCount >= resultsWanted) {
                await Actor.pushData(batch);
                log.info(`Saved ${savedCount}/${resultsWanted} reviews from ${slug}.`);
                batch = [];
            }
        }

        if (batch.length) {
            await Actor.pushData(batch);
            log.info(`Saved ${savedCount}/${resultsWanted} reviews from ${slug}.`);
        }

        if (savedCount < resultsWanted && detailRequests >= maxDetailRequests) {
            log.warning(
                `Stopped ${slug} after ${detailRequests} review requests without reaching ${resultsWanted} results.`,
            );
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
