## Selected API

- Endpoint: `RepVue Next.js Flight payload embedded in the review page response`
- Access method: Browser-loaded page with Playwright Firefox, then extract structured payload from `self.__next_f.push(...)` script chunks
- Auth: No account auth required for public company review pages
- Pagination: The current public payload exposes a single review batch per company page; `max_pages` is kept as a forward-compatible cap
- Fields available:
  - Company profile metadata such as `id`, `name`, `industry`, `description`, `website`, `careers_url`, `repvue_score`, `ratings_count`, `verified_ratings_count`, `verified_ratings_percent`, `quota_attainment`, `funding_source`, `size`
  - Review objects such as `id`, `slug`, `body`, `created_at`, `content_categories`, `followup_question`, `followup_answer`, `prompt`, `rating_verified`, `reviewer_role_tag`, `reviewer_location_tag`, `upvotes`
  - Nested rating metadata such as `average_metric_rating`, `created_at`, `type`, `user_color`, `user_status`
- Fields missing in the original actor:
  - All RepVue review fields and company review metadata, because the original project was still scraping Remote.co jobs
- Field count: 30+ useful output fields

## Why this source was selected

RepVue does not expose a stable public REST or GraphQL review endpoint in normal page traffic. The live site serves review data through Next.js Flight payloads after a Vercel security checkpoint. Direct unauthenticated HTTP requests to the page returned the Vercel checkpoint instead of review data, while Playwright-loaded pages consistently exposed the structured review payload.

## Rejected candidates

- URLScan-style public API candidates: No richer public JSON endpoint was surfaced for review data
- `?_rsc=...` prefetch requests: They were available, but the observed prefetch responses were metadata-only or route-prefetch payloads rather than a stable full review dataset
- JSON-LD alone: Useful for detail-page fallback, but too shallow compared with the full review payload
- HTML selectors: Rejected to avoid brittle markup parsing

## Runtime decision

- The actor stays browser-assisted because RepVue blocks direct plain HTTP access with the Vercel checkpoint
- Extraction stays data-payload based, not selector based: Playwright loads the page, then the actor parses the structured Next.js Flight payload instead of scraping DOM text
