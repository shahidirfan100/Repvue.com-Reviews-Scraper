## Selected API

- **Endpoint**: `https://www.repvue.com/companies/{companySlug}/reviews` (HTML page with Next.js Flight payload)
- **Method**: GET
- **Access method**: Direct HTTP with `gotScraping` — no browser needed
- **Auth**: No account auth required
- **Pagination**: Single SSR batch of ~50 reviews per URL. No server-side pagination via query params.
- **Fields available**:
  - Company: `id`, `slug`, `name`, `industry`, `description`, `website`, `careers_url`, `repvue_score`, `ratings_count`, `average_rating`, `verified_ratings_count`, `verified_ratings_percent`, `funding_source`, `size`, `active_jobs_count`, `has_reviews`, `has_active_jobs`, `published_status`, `last_headcount`, `logo`, `fka`, `top_percent`, `customer_claimed`, `show_job_ads`, `show_performance_metrics`, `benefits_active`, `culture_active`, `free_preview`, `indexable`, `indexable_company_salaries`, `medical`, `aged`, `published`
  - Reviews: `id`, `slug`, `body`, `created_at`, `avatar_color`, `pinned`, `upvotes`, `vote_value`, `reviewer_role_tag`, `reviewer_location_tag`, `rating_verified`, `content_categories` (nested `id`, `category`), `followup_question`, `followup_answer`, `response`, `prompt` (nested `category`, `value`, `change`), `rating` (nested `id`, `average_metric_rating`, `created_at`, `type`, `user_color`, `user_status`)
- **Field count**: 33+ company fields, 17+ review fields
- **Works with**: `gotScraping` — plain HTTP with header generation

## Why this source was selected

- **Direct HTTP works**: `gotScraping` with proper header generation (Firefox 120+, Windows desktop) bypasses Vercel edge security
- **No browser needed**: Eliminates Playwright entirely, reducing Docker image size, memory, and startup time
- **Rich data**: 50 reviews per page with all company metadata and nested review fields
- **Stable**: SSR Flight payload is always present on review page responses

## Rejected candidates

- **URLScan / public API**: No public REST or GraphQL endpoint found for review data
- **Browser-based Playwright**: Returns 429 due to Vercel challenge detection; also slower and heavier
- **Pagination via `?page=N`**: Returns page HTML but without review Flight data — reviews are client-fetched beyond page 1

## Runtime decision

- **No Playwright**: `gotScraping` with `headerGeneratorOptions` for Firefox/Windows fingerprint consistently returns 200
- **Flight payload extraction**: Parse `self.__next_f.push(...)` from the HTML to extract structured company + reviews JSON
- **Per-URL limit**: Each URL returns ~50 reviews max. `results_wanted` caps the total across all URLs.
