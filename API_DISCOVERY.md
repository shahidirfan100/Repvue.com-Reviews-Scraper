## Selected API

- **Endpoint**: `https://api.repvue.com/api/companies/{slug}` (company data) + `https://api.repvue.com/api/companies/{slug}/reviews?per_page=N&page=M` (reviews)
- **Method**: GET
- **Access method**: Direct HTTP with `gotScraping` — no browser, no headers, no auth
- **Pagination**: Full pagination via `page` + `per_page` query params. Response includes `meta` object with `page`, `per_page`, `total_pages`, `total_count`, `next_page`, `prev_page`.
- **Fields available**:
  - Company: `id`, `slug`, `name`, `industry`, `description`, `website`, `careers_url`, `repvue_score`, `ratings_count`, `average_rating`, `verified_ratings_count`, `verified_ratings_percent`, `funding_source`, `size`, `active_jobs_count`, `has_reviews`, `has_active_jobs`, `published_status`, `quota_attainment`
  - Reviews: `id`, `slug`, `body`, `created_at`, `avatar_color`, `pinned`, `upvotes`, `reviewer_role_tag`, `reviewer_location_tag`, `rating_verified`, `content_categories` (nested `id`, `category`), `followup_question`, `followup_answer`, `response`, `prompt` (nested `category`, `value`, `change`), `rating` (nested `id`, `average_metric_rating`, `created_at`, `type`, `user_color`, `user_status`)
- **Field count**: 20+ company fields, 21+ review fields
- **Works with**: Plain HTTP request — no headers or fingerprinting needed

## Why this source was selected

- **Direct API**: Clean JSON REST API returns all data in structured format — no HTML parsing, no Flight payload extraction, no browser needed
- **No auth required**: Public API, no tokens, no cookies, no rate limiting observed
- **Fast**: Single request fetches up to 100 reviews; all 74 SolarWinds reviews in one call
- **Full pagination**: `total_pages`, `next_page` support allows complete dataset retrieval
- **Lightweight**: Docker image uses `apify/actor-node:24` (~150MB vs 1.5GB with Playwright)

## Rejected candidates

- **Playwright/HTML scraping**: Returns 429 from Vercel edge security on all requests. Slower, heavier.
- **Flight payload extraction** (`self.__next_f.push`): Works but limited to ~50 reviews per page; requires HTML parsing; fragile against RSC format changes.

## Runtime decision

- **No Playwright, no browser**: `gotScraping` on plain URLs works with zero configuration
- **REST API**: Direct JSON endpoints for both company metadata and paginated reviews
- **Per-URL limit**: `results_wanted` caps total across all URLs. `per_page=100` gets all reviews in 1-2 pages for most companies.
