import { Actor, log } from 'apify';
import { gotScraping } from 'got-scraping';

const DEFAULT_RESULTS_WANTED = 20;
const API_PER_PAGE = 100;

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
        log.info(`Fetching company data for ${slug}`);

        const companyResp = await gotScraping({
            url: `https://api.repvue.com/api/companies/${slug}`,
            timeout: { request: 15000 },
        });
        const company = JSON.parse(companyResp.body);

        log.info(`Fetching reviews for ${slug}`);
        let page = 1;
        let totalAvailable = 0;

        while (page > 0 && savedCount < resultsWanted) {
            const reviewsResp = await gotScraping({
                url: `https://api.repvue.com/api/companies/${slug}/reviews?per_page=${API_PER_PAGE}&page=${page}`,
                timeout: { request: 15000 },
            });
            const data = JSON.parse(reviewsResp.body);
            const reviews = data.reviews || [];
            const meta = data.meta || {};

            if (page === 1) {
                totalAvailable = meta.total_count || reviews.length;
                log.info(`Found ${totalAvailable} total reviews for ${slug}`);
            }

            let unfiltered = reviews;
            if (target.reviewSlug) {
                unfiltered = reviews.filter((r) => r.slug === target.reviewSlug);
            }

            const items = [];

            for (const review of unfiltered) {
                if (savedCount >= resultsWanted) break;
                if (!review?.slug || seenReviewSlugs.has(review.slug)) continue;

                const record = buildReviewRecord({ company, review, requestInfo: target });
                if (record) {
                    seenReviewSlugs.add(review.slug);
                    items.push(record);
                    savedCount++;
                }
            }

            if (items.length) {
                await Actor.pushData(items);
                log.info(`Saved ${items.length} reviews from ${slug} page ${page}. Total: ${savedCount}/${resultsWanted}`);
            }

            if (reviews.length < API_PER_PAGE || savedCount >= resultsWanted) break;
            page = meta.next_page || (page + 1);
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
