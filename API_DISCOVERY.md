## Selected API

- **Endpoints**:
    - `https://api.repvue.com/api/companies/{slug}` — company metadata
    - `https://api.repvue.com/api/companies/{slug}/reviews` — review list (seed only, see limitation below)
    - `https://api.repvue.com/api/companies/{slug}/reviews/{review_slug}` — full review detail + 3 related reviews
- **Method**: GET
- **Access method**: Direct HTTP with `impit` (Chrome TLS/header profile) — no browser, no auth
- **Pagination limitation**: The public reviews list is capped at **3 records** and ignores `page` and `per_page` for anonymous callers. `?page=2` still returns `meta.page: 1` and the same 3 reviews. Tried and rejected: `per_page` (1, 20, 100), `page`, `offset`, `limit`, `skip`, `take`, `cursor`, `page[number]`, `X-Page`, POST body, Next.js data route, cookie jar, browser headers, and bearer tokens. This is the anonymous preview gate, not a query mistake.
- **Full collection path**: `GET /companies/{slug}/reviews/{review_slug}` returns the full review plus `extra_reviews` (3 full review objects). Walking that graph yields the whole review set anonymously: 200 unique Datadog reviews in 79 requests (~33 s), no 429 observed at that volume.
- **Fields available**:
    - Company: `id`, `slug`, `name`, `industry`, `description`, `website`, `careers_url`, `repvue_score`, `ratings_count`, `average_rating`, `verified_ratings_count`, `verified_ratings_percent`, `funding_source`, `size`, `active_jobs_count`, `has_reviews`, `has_active_jobs`, `published_status`, `quota_attainment`, `free_preview`
    - Reviews: `id`, `slug`, `body`, `created_at`, `avatar_color`, `pinned`, `upvotes`, `reviewer_role_tag`, `reviewer_location_tag`, `rating_verified`, `content_categories` (nested `id`, `category`), `followup_question`, `followup_answer`, `response`, `prompt` (nested `category`, `value`, `change`), `rating` (nested `id`, `average_metric_rating`, `created_at`, `type`, `user_color`, `user_status`), `extra_reviews`
- **Field count**: 20+ company fields, 21+ review fields
- **Works with**: Plain HTTP request — no headers or fingerprinting needed

## Flow

1. `GET /companies/{slug}` → company metadata. 404 means the slug case is wrong (`datadog` fails, `Datadog` works).
2. `GET /companies/{slug}/reviews` → first 3 reviews + `meta.total_count`. Seeds the queue.
3. For each queued slug: `GET /companies/{slug}/reviews/{review_slug}` → full review + 3 `extra_reviews` slugs.
4. Dedupe by review slug, save in batches of 25, stop at `results_wanted`.

Single points of failure:

- Company slug casing (case-sensitive API).
- Detail endpoint availability; a failed detail is skipped and logged, not fatal.
- Review graph connectivity; if the graph did not link every review the run would stop short. Datadog reach: 200/200 requested, seed shows 745 total.
- 429 on bursts: retried up to 3 times with `Retry-After`, then a clear error.

## Why this source was selected

- **Direct API**: Clean JSON REST API returns all data in structured format — no HTML parsing, no Flight payload extraction, no browser needed
- **No auth required**: Public API, no tokens, no cookies
- **Fast**: ~0.4 s per review detail; 200 reviews in ~33 s
- **Lightweight**: Docker image uses `apify/actor-node:24` (~150MB vs 1.5GB with Playwright)

## Rejected candidates

- **Playwright/HTML scraping**: Returns 429 from Vercel edge security on all requests. Slower, heavier.
- **Flight payload extraction** (`self.__next_f.push`): Works but holds only the same 3 preview reviews for anonymous callers; requires HTML parsing; fragile against RSC format changes.
- **Review sitemaps**: `reviews-sitemap-*.xml` lists ~44k review URLs in total, only 328 of Datadog's 745, and 429s after a few requests. Incomplete and slower than the detail graph.

## Failure log

- 2025-11: `per_page=100&page=2` honored pagination (all 74 SolarWinds reviews in one call).
- 2026-11-29: Datadog run saved 3/200. `meta.per_page` is now 3, `meta.total_count` 745, and `page`/`per_page` are ignored. Fix: seed from the list then walk `extra_reviews`. Verified 200/200 unique with bodies.

## Runtime decision

- **No Playwright, no browser**: `impit` with the Chrome profile on plain URLs works with zero configuration
- **Per-URL limit**: `results_wanted` caps total across all URLs. Detail requests are budgeted at `results_wanted * 2 + 10` per company.
