# OES - User Application Production Readiness Audit

**Audit date:** 2026-12-01  
**Scope:** User-facing mobile and web applications, supporting API server, database integration, and deployment configuration  
**Method:** Static source audit, route/data-flow tracing, configuration review, dependency/file inventory, and non-destructive TypeScript validation  
**Production data modified:** No  
**Source files modified:** No

## A. Executive Summary

### Overall application condition

The repository contains substantial mobile and web implementations for learning, test delivery, subscriptions, chat, saved work, and the NTA exam experience. The mobile and web projects passed focused TypeScript checks (`--noEmit`) during this audit. The codebase is not currently suitable for public production release, because several confirmed authentication, payment, and credential-handling defects can grant unintended access or expose paid features and secrets.

### Production readiness assessment

**Status: NOT READY FOR PRODUCTION**

The primary blockers are:

1. Confirmed exposed production-style credentials and secrets in client and server source.
2. Development payment activation that grants subject access without a verified payment.
3. A web protected-route component that reports every user as authenticated.
4. Incorrect or hardcoded web test route data.
5. Profile and subscription operations that can silently report success even when the database fails or is not configured.
6. No meaningful automated test suite for the critical user workflows.

### Biggest risks

- Users or package redistribution could expose an AI key, Yunora credentials, JWTs, or Razorpay secret.
- Client-controlled local-storage subscription state can unlock content outside verified server authorization.
- A simulated payment flow can create a false transaction success.
- Authentication state is inconsistent across mobile and web implementations.
- Database-dependent operations fail silently, creating false confidence and data loss risk.

## B. Project Architecture

### Technology stack

- **Mobile:** React Native 0.81.5, Expo 54, Expo Router, React 19.1, React Query, AsyncStorage
- **Web:** React 19, Vite, Wouter, React DOM
- **Authentication:** Firebase Email/Password, Firebase Google sign-in, phone OTP, and an external OTP/backend login service
- **AI:** Groq OpenAI-compatible chat API
- **Payments:** Razorpay
- **Backend:** Express 5 API server
- **Database:** PostgreSQL through Drizzle ORM
- **Curriculum/content backend:** External Yunora/Kpark API
- **Schema tooling:** OpenAPI/Orval/Zod/Drizzle
- **Build/deployment:** pnpm workspace, Expo EAS, Vite, plain Node Express

### Frontend architecture

The mobile app uses Expo Router file-based routing under `artifacts/mobile/app`. Global profile, board, standard, history, saved questions, subscription, and unlock state are primarily stored in AsyncStorage and mirrored to web `localStorage` on web builds.

The web app uses Wouter routes in `artifacts/web/src/App.tsx`, with application state in `artifacts/web/src/context/AppContext.tsx`. It provides Dashboard, Subjects, Chapters, Topics, tests, chat, history, saved content, payment, settings, and NTA routes.

### Backend integration

The app integrates with:

- `https://kpark-edu.web.app/api` for curriculum and subscription operations
- `https://otp.kparkit.com` for OTP functionality
- Firebase for identity and OTP
- Groq for AI chat and generation
- Razorpay for payments
- An internal Express server for profiles, plans, and payment verification

### Main dependencies

Main dependencies are declared in:

- `artifacts/mobile/package.json`
- `artifacts/web/package.json`
- `artifacts/api-server/package.json`
- `package.json`

## C. Complete Screen Audit

### Mobile/Expo screens

| Screen/file | Audit findings |
|---|---|
| Welcome | Public route; navigation and onboarding assumptions require device/E2E confirmation. |
| Login | Confirmed sign-in UI and fallback auth flow; password-reset control has no handler. |
| Register | Firebase/backend registration logic exists; partial-failure behavior is unverified. |
| Onboarding | Board/standard state is stored locally and must be verified against server profile. |
| `(tabs)/index` | Redirect-only entry route; no crash under loaded state; loading state is handled. |
| Subjects | Curriculum loading, search, unlock state, and navigation require live backend verification. |
| Subject | Course navigation and subject-dependent state require live backend verification. |
| Chapters | Curriculum navigation and search require live backend verification. |
| Topics | Topic loading and search require live backend verification. |
| Topic Dashboard | Test/chat/report entry points require workflow verification. |
| Chat | Groq integration exists; prompt, quota, network, and key-handling behavior need live verification. |
| Test Config | Configuration UI exists; selected difficulty breakdown is not fully passed to TestQuiz. |
| Test Quiz | Timer, answer marking, submission, and history logic exist; fabricated MCQ options occur on the web variant. |
| Explanation | Explanation and answer display require live response verification. |
| History | Local history behavior exists, but server synchronization is not established. |
| Saved | Local save/unsave behavior exists; cross-device synchronization is unverified. |
| Mistakes | Local mistake tracking, clearing, and PDF behavior require workflow verification. |
| Flashcard | Bank loading and fallback behavior require live backend verification. |
| Payment | Development/native fallback can simulate payment behavior. |
| Checkout | Native/web checkout includes test success handling with synthetic payment fields. |
| Classroom Slides | Print/media behavior requires device verification. |
| Questions PDF | Large custom document workflow has substantial complexity and limited automated coverage. |
| Report Card | Local history/report rendering requires workflow and print verification. |
| Settings | Sign-out clears app data but some destructive actions lack server-side revocation confirmation. |
| 404 | Basic Expo Router not-found screen and home link exist. |

### Web routes

| Route/file | Audit findings |
|---|---|
| `/` / Landing | Marketing and entry navigation; no route-level authentication check. |
| `/login` | OTP, Firebase phone, and Google login implementation; session persistence must be verified. |
| `/onboarding` | Profile board/standard setup. |
| `/dashboard` | Main dashboard and feature entry points. |
| `/subjects` | Subject loading and unlock indicators. |
| `/subjects/:id/chapters` | Chapter navigation. |
| `/chapters/:id/topics` | Topic navigation. |
| `/topics/:id/dashboard` | Topic-level test and learning entry points. |
| `/test-config` | Test parameters and language discovery. |
| `/test/:subjectId/:chapterId` | Confirmed hardcoded Physics/Ch3 props in route rendering; fake options are generated if no options are returned. |
| `/topics/:id/flashcards` | Flashcard workflow. |
| `/explanation` | Explanation rendering. |
| `/chat` | AI chat workflow. |
| `/history` | Local test history. |
| `/saved` | Local saved questions. |
| `/settings` | Profile and logout behavior. |
| `/payment` and `/plans` | Simulated payment activation and live Razorpay branches. |
| `/nta/login` | NTA login UI. |
| `/nta/instructions` | Exam instructions. |
| `/nta/exam` | Timer/exam workflow. |

## D. Complete Functionality Audit

### Confirmed working or implemented

- Mobile and web projects compile under focused TypeScript `--noEmit` checks.
- Mobile route guards redirect unauthenticated users and incomplete onboarding users.
- Firebase and external OTP login flows contain implemented success/error branches.
- Board, standard, test history, saved questions, and subscription state are persisted locally.
- Curriculum, test, chat, PDF, payment, and settings screens have implemented UI/data paths.
- Mobile provides a root error boundary and fallback UI.
- The API server validates required profile email fields and plan/payment request bodies sufficiently for basic operation.

### Confirmed broken or unsafe

- Web routes do not use a real protected route; `ProtectedRoute` is never wired into the current route switch and its local implementation is always authenticated.
- Mobile login “Forgot Password?” is rendered without an action.
- Web test route ignores URL subject/chapter values and passes fixed Physics/Ch3 values.
- Web test loading fabricates True/False/Option C/Option D if the server omits options.
- Web and native payment paths contain development simulation branches.
- Native checkout synthetic success can call the verification endpoint with fake payment values.
- Server profile writes can silently succeed while database operations are unavailable.
- Payment verification returns success after signature validation but may silently fail to persist subscription state.

### Working only under conditions / unverified

- Cross-device profile synchronization depends on backend database availability.
- Payment availability depends on external admin configuration and backend plan verification.
- OTP and phone login depend on external Firebase/backend services.
- AI chat depends on Groq key availability and configured external model access.
- Cross-platform Google sign-in depends on correctly configured OAuth redirect/client settings.
- Curriculum data depends on external Yunora API response shape and authorization.
- Subject unlock state depends on backend subscription status and local merged state.

## E. Security Findings

### SEC-001 - Production-style Groq API key committed in mobile environment

- **Severity:** CRITICAL
- **Affected file/location:** `artifacts/mobile/.env:1`
- **Affected screen/workflow:** AI chat, explanations, question generation
- **Evidence:** An active-looking Groq key is committed to the repository and is likely packaged as an `EXPO_PUBLIC_*` value.
- **Reproduction:** Inspect the `.env` file or extract the mobile JavaScript bundle.
- **Expected behavior:** Secrets remain server-side and are never distributed in a client bundle.
- **Actual behavior:** A secret is stored in a repository and may be included in client builds.
- **Potential production impact:** API quota theft, billing abuse, credential rotation outage.
- **Recommended solution:** Revoke and rotate the key, remove it from Git history as required, use a backend-owned AI proxy, and add secret scanning.
- **Fix dependencies/risks:** Requires AI backend/usage controls and operational key revocation.
- **Classification:** Confirmed credential exposure.

### SEC-002 - Hardcoded Yunora administrator credentials and default JWTs

- **Severity:** CRITICAL
- **Affected file/location:**
  - `artifacts/mobile/services/api.ts:8-19`
  - `artifacts/web/src/services/api.ts:5-13`
- **Affected screen/workflow:** Every curriculum/API call
- **Evidence:** The clients contain fallback administrator credentials and default bearer JWT values.
- **Reproduction:** Inspect source or extract web/mobile bundles; the values are immediately usable client-side.
- **Expected behavior:** Users authenticate with short-lived, least-privilege identities; no admin fallback exists.
- **Actual behavior:** Client applications embed privileged service credentials and static tokens.
- **Potential production impact:** Unauthorized content access, account/role abuse, full API access if backend authorization is weak.
- **Recommended solution:** Revoke tokens, change credentials, remove hardcoded service login, and implement server-to-server service authentication with role-scoped tokens.
- **Fix dependencies/risks:** Requires backend auth changes and migration of all Yunora API calls.
- **Classification:** Confirmed credential/token exposure.

### SEC-003 - Hardcoded Razorpay key secret

- **Severity:** CRITICAL
- **Affected file/location:** `artifacts/api-server/src/routes/payments.ts:12,82`
- **Affected screen/workflow:** Order creation and signature verification
- **Evidence:** A fallback Razorpay key secret is committed in server source.
- **Reproduction:** Inspect the server route or read the built server bundle.
- **Expected behavior:** Secret exists only in deployment environment variables and is never sent to clients.
- **Actual behavior:** A fallback secret is present in source.
- **Potential production impact:** Payment tampering, fraudulent verification if the key/secret is live or reused.
- **Recommended solution:** Revoke/rotate the secret, remove fallback values, fail startup if payment environment variables are absent, and add server-side audit logging.
- **Fix dependencies/risks:** Requires payment-provider credential rotation and safe secret management.
- **Classification:** Confirmed secret exposure; live/reused status requires provider verification.

### SEC-004 - Web route protection is a mock

- **Severity:** HIGH
- **Affected file/location:** `artifacts/web/src/components/ProtectedRoute.tsx:4-6`
- **Affected screen/workflow:** All web protected routes
- **Evidence:** `isAuthenticated` is permanently true and user identity is not consulted.
- **Reproduction:** Render `ProtectedRoute`; it will always accept children.
- **Expected behavior:** Unauthenticated users are redirected to login.
- **Actual behavior:** The component treats every session as authenticated, and it is not used as a route wrapper anyway.
- **Potential production impact:** UI-level access controls provide no protection; backend authorization becomes the sole protection.
- **Recommended solution:** Remove mock auth and enforce real context-backed route guards plus server authorization.
- **Fix dependencies/risks:** Requires completing web login/session integration.
- **Classification:** Confirmed implementation defect.

### SEC-005 - Client-controlled subject unlock state

- **Severity:** CRITICAL
- **Affected file/location:**
  - `artifacts/mobile/context/AppContext.tsx:380-399`
  - `artifacts/web/src/context/AppContext.tsx:63-75,96-104`
- **Affected screen/workflow:** Subject access and payment
- **Evidence:** Unlock state is stored locally and the UI unlock helper can be called directly after a simulated flow.
- **Reproduction:** Set unlocked-subject local storage state or trigger a simulated payment branch.
- **Expected behavior:** Server verifies the subscription on every entitlement-sensitive request.
- **Actual behavior:** Client state determines whether UI content is considered unlocked.
- **Potential production impact:** Paid content may be unlocked without payment.
- **Recommended solution:** Treat local state only as cache; enforce entitlements server-side and never trust a client-only unlock flag.
- **Fix dependencies/risks:** Requires backend entitlement APIs and all subject/data endpoints to enforce authorization.
- **Classification:** Confirmed access-control weakness.

### SEC-006 - Implicit OAuth access-token flow

- **Severity:** MEDIUM
- **Affected file/location:** `artifacts/mobile/app/login.tsx:195-204`
- **Affected screen/workflow:** Native Google sign-in
- **Evidence:** Native login uses `response_type=token`, causing an OAuth access token to return in the URL fragment.
- **Reproduction:** Initiate Google sign-in on native and inspect the callback URL.
- **Expected behavior:** Use an authorization-code flow with PKCE or the platform SDK.
- **Actual behavior:** A bearer token is exposed to browser/WebView result handling.
- **Potential production impact:** Token interception or leakage in logs/history.
- **Recommended solution:** Use Firebase/native provider flows or OAuth authorization code + PKCE with secure redirect handling.
- **Fix dependencies/risks:** Requires OAuth provider configuration and callback verification.
- **Classification:** Confirmed design weakness, backend verification still needed.

### SEC-007 - Firebase API configuration and auth service exposure

- **Severity:** INFORMATIONAL
- **Affected file/location:** `artifacts/mobile/services/firebase.ts:22`, `artifacts/web/src/services/firebase.ts:12`
- **Affected screen/workflow:** Firebase authentication
- **Evidence:** Firebase web API keys are embedded in client source.
- **Expected behavior:** Firebase API configuration can be public, but unauthorized Firebase resources must be protected by rules and restrictions.
- **Actual behavior:** Restriction/auth configuration could not be verified locally.
- **Potential production impact:** Misconfigured API keys or permissive rules could permit abuse.
- **Recommended solution:** Verify Firebase key restrictions, Authentication providers, SMS abuse protection, App Check, and security rules.
- **Fix dependencies/risks:** Requires Firebase Console verification.
- **Classification:** Potential risk, not a confirmed Firebase-console vulnerability.

### SEC-008 - CORS and logging require production verification

- **Severity:** MEDIUM
- **Affected file/location:** `artifacts/api-server/src/app.ts:14-16`
- **Affected screen/workflow:** All API users
- **Evidence:** CORS is enabled with the default permissive configuration and request logging omits payload/authorization.
- **Potential production impact:** Cross-origin API abuse if credentials or permissive API methods expand; unverified origin policy.
- **Recommended solution:** Configure exact production origins, credentials policy, and security headers. Verify logs do not capture secrets or PII.
- **Classification:** Potential risk, backend deployment verification required.

## F. Performance Findings

### PERF-001 - Large monolithic mobile screens/components

- **Severity:** MEDIUM
- **Affected file/location:** `artifacts/mobile/app/questions-pdf.tsx`, `artifacts/mobile/components/MessageContent.tsx`
- **Impact:** Larger JavaScript bundle and slower update cycles.
- **Recommended solution:** Split PDF, message rendering, and test components; memoize expensive rendering only after profiling.

### PERF-002 - Client fetches full lists and requests multiple backends

- **Severity:** MEDIUM
- **Affected file/location:** `artifacts/mobile/services/api.ts`, `artifacts/web/src/services/api.ts`
- **Impact:** Redundant network work and payload transfer. One `yunoraList` call requests 200 rows while full-screen flows may fetch again.
- **Recommended solution:** Use server pagination/caching and consolidate API providers.

### PERF-003 - React Query retry/refocus behavior

- **Severity:** LOW
- **Affected file/location:** `artifacts/mobile/app/_layout.tsx:30-35`
- **Impact:** Refocus/refetch can generate duplicate API calls or stale UI during unreliable network transitions.
- **Recommended solution:** Define per-query retry/stale policies and use request cancellation.

### PERF-004 - Random sorting and client-side question slicing

- **Severity:** LOW
- **Affected file/location:** `artifacts/web/src/pages/TestQuiz.tsx:51-60`
- **Impact:** `Math.random()` plus repeated full-bank retrieval gives inconsistent test creation and costly browser work.
- **Recommended solution:** Server-side test generation with deterministic seed support and pagination.

### PERF-005 - Unoptimized media/assets require verification

- **Severity:** UNVERIFIED
- **Affected screen/workflow:** All screens, especially diagrams and PDF output
- **Impact:** Potential large image downloads or print generation latency.
- **Recommended solution:** Audit asset dimensions, formats, lazy loading, and image caching.

## G. API and Database Findings

### API-001 - External fallback authentication is embedded in clients

- **Severity:** CRITICAL
- **Affected file/location:** Mobile/web API service files
- **Evidence:** All client calls obtain or fall back to a privileged hardcoded JWT.
- **Impact:** Stolen credentials can be reused outside app UI.

### API-002 - Single production base URL is used by the fallback logic

- **Severity:** LOW
- **Affected file/location:** `artifacts/mobile/services/api.ts:150-180`, `artifacts/web/src/services/api.ts:128-158`
- **Evidence:** `BASE_URLS` contains only one URL despite the fallback loop.
- **Impact:** Network retry logic provides no real redundancy.

### API-003 - Server profile writes silently succeed on database failure

- **Severity:** HIGH
- **Affected file/location:** `artifacts/api-server/src/routes/users.ts:44-69`
- **Evidence:** Missing database or DB exceptions return success.
- **Expected behavior:** The API reports persistence success only when the database write completes.
- **Actual behavior:** Clients receive success after no record is stored.
- **Impact:** Lost profile or subscription state.

### API-004 - Payment verification may not persist subscription state

- **Severity:** HIGH
- **Affected file/location:** `artifacts/api-server/src/routes/payments.ts:82-104`
- **Evidence:** Database insert/upsert failures are logged and ignored.
- **Impact:** A valid payment may appear verified without granting and retaining access.

### API-005 - Plan data is fetched from production during server order creation

- **Severity:** HIGH
- **Affected file/location:** `artifacts/api-server/src/routes/payments.ts:20-47`
- **Evidence:** Order creation fetches plan prices from the external production API using the caller authorization header.
- **Impact:** Availability and authorization depend on a third party; response changes can break payment creation.

### API-006 - Database configuration is optional

- **Severity:** HIGH
- **Affected file/location:** `lib/db/src/index.ts`, `artifacts/api-server/src/routes/plans.ts:9-16`
- **Evidence:** `db` is null unless `DATABASE_URL` exists; plans endpoint returns HTTP 500 in that state.
- **Impact:** Core profile/plan features are unavailable or silently inconsistent across deployments.

### DB-001 - Application state is primarily client local storage

- **Severity:** HIGH
- **Affected file/location:** Both app context implementations
- **Evidence:** Tests, saved questions, mistakes, and unlock status rely heavily on device/browser storage.
- **Impact:** Data loss on reinstall/clear storage, no cross-device consistency, and weak integrity.

### DB-002 - Payment state has no persisted order/idempotency model

- **Severity:** HIGH
- **Affected file/location:** Payment routes and mobile/web payment UI
- **Evidence:** No confirmed order record or idempotency key is persisted before/after verification.
- **Impact:** Duplicate callbacks or retries can produce inconsistent records.

### DB-003 - Schema may not be migrated or production database may be absent

- **Severity:** UNVERIFIED
- **Affected file/location:** `lib/db/drizzle.config.ts`
- **Evidence:** Database integration exists but migration/deployment status was not verified.
- **Impact:** Runtime writes may fail even when `DATABASE_URL` is configured.

## H. Responsive and Accessibility Findings

### RESP-001 - Mobile orientation is forcibly portrait

- **Severity:** LOW
- **Affected file/location:** `artifacts/mobile/app.json:5-8`
- **Impact:** Tablet/landscape users may have reduced utility.
- **Recommended solution:** Verify landscape behavior before restricting/relaxing orientation.

### RESP-002 - Web and mobile responsive behavior is unverified

- **Severity:** HIGH
- **Affected screen/workflow:** Entire application
- **Evidence:** Static audit found responsive branches, but no browser/device test was executed.
- **Impact:** Overflow, overlapping panels, navigation loss, or inaccessible controls may exist at real breakpoints.

### A11Y-001 - Accessibility semantics are inconsistent

- **Severity:** HIGH
- **Affected screen/workflow:** Web and mobile interactive controls
- **Evidence:** Many custom buttons and Pressables exist; not every control has a label, role, focus behavior, or keyboard handling.
- **Examples:** Mobile forgot-password control has no action; web sidebar collapse button lacks an accessible label; several icon-only web/mobile controls lack explicit labels.
- **Impact:** Keyboard and screen-reader users cannot reliably operate the app.

### A11Y-002 - Color contrast needs automated verification

- **Severity:** MEDIUM
- **Affected screen/workflow:** Entire UI
- **Evidence:** Existing theme colors and semi-transparent text must be tested against WCAG ratios.
- **Impact:** Text or controls may fail contrast requirements.

### A11Y-003 - Modal/dialog focus and error announcements are unverified

- **Severity:** MEDIUM
- **Affected screen/workflow:** Checkout, alerts, NTA exam, error fallback
- **Evidence:** Modal and WebView flows do not provide confirmed focus trapping or screen-reader announcements.
- **Impact:** Focus loss and unreadable errors for assistive technology users.

### A11Y-004 - Heading hierarchy and form labels are unverified

- **Severity:** MEDIUM
- **Affected screen/workflow:** Web login, settings, test configuration, payment
- **Evidence:** Custom form controls may rely on placeholders rather than explicit labels.
- **Impact:** Inputs and headings may be difficult to identify.

## I. Stability and Error Handling

### REL-001 - Mobile login and registration contain partial-failure paths

- **Severity:** MEDIUM
- **Affected file/location:** `artifacts/mobile/app/login.tsx`, `artifacts/mobile/app/register.tsx`
- **Evidence:** Firebase success can coexist with backend registration/profile failure; app may create a device session before server setup completes.
- **Impact:** Account exists in one system but not others.

### REL-002 - API responses are weakly validated

- **Severity:** HIGH
- **Affected file/location:** Mobile/web API service implementations
- **Evidence:** Clients perform assumptions or partial shape normalization but many endpoints do not validate with runtime schemas.
- **Impact:** Unexpected nulls, arrays, or field changes can crash or silently display wrong data.

### REL-003 - Silent catch blocks hide failures

- **Severity:** MEDIUM
- **Affected file/location:** Multiple app context, API, chat, and payment files
- **Evidence:** Numerous `catch {}` or catch-and-fallback blocks suppress errors.
- **Impact:** Users cannot distinguish offline, invalid session, unsaved data, or service failure.

### REL-004 - Web app lacks a root error boundary

- **Severity:** HIGH
- **Affected file/location:** `artifacts/web/src/main.tsx`, `artifacts/web/src/App.tsx`
- **Evidence:** A mobile error boundary exists, but no web equivalent was identified.
- **Impact:** A single render exception can unmount or destabilize the web application.

### REL-005 - Web test submission catches the server submission failure

- **Severity:** LOW
- **Affected file/location:** `artifacts/web/src/pages/TestQuiz.tsx:165`
- **Evidence:** Server test submission failure is logged, while local history is still saved.
- **Impact:** Analytics can exist locally but never reach the backend.

### REL-006 - Session token fallback behavior

- **Severity:** MEDIUM
- **Affected file/location:** Mobile/web API token functions
- **Evidence:** Expired static tokens may be used after sign-in failure or replaced from a service fallback.
- **Impact:** Inconsistent identity, stale authorization, and difficult logout behavior.

## J. Production Deployment Findings

### DEP-001 - Production environment variable handling is inconsistent

- **Severity:** HIGH
- **Affected file/location:** `.env`, service files, API server
- **Evidence:** Public keys and secrets use mixed environment names and hardcoded fallbacks.
- **Impact:** Builds may accidentally ship development credentials or behave differently across environments.

### DEP-002 - API server requires `PORT`

- **Severity:** INFORMATIONAL
- **Affected file/location:** `artifacts/api-server/src/index.ts:5-13`
- **Evidence:** Server intentionally fails startup if `PORT` is missing or invalid.
- **Impact:** This is safe only if hosting configuration is complete.

### DEP-003 - Vite SPA refresh behavior is not deploy-verified

- **Severity:** MEDIUM
- **Affected file/location:** `artifacts/web/vite.config.ts`
- **Evidence:** Wouter routes require hosting rewrites for direct and refresh URLs.
- **Impact:** Direct URLs or browser refreshes may return 404 on static hosting.

### DEP-004 - Expo web is configured for single output

- **Severity:** LOW
- **Affected file/location:** `artifacts/mobile/app.json`
- **Evidence:** Web output is configured as `single`; route/deep-link refresh behavior must be verified on hosting.
- **Impact:** Deep links may fail on static hosts.

### DEP-005 - Source maps/error monitoring are unverified

- **Severity:** MEDIUM
- **Affected screen/workflow:** Mobile, web, API
- **Evidence:** No complete release monitoring configuration was found.
- **Impact:** Slow incident detection and incomplete stack traces.

### DEP-006 - Build process can generate artifacts

- **Severity:** INFORMATIONAL
- **Evidence:** This audit ran mobile, web-app, and API server `tsc --noEmit` checks only. It did not run the production bundlers or deploy.
- **Impact:** Bundle and asset compilation, EAS, and Vite production output remain unverified.

## K. Testing Gaps

### TEST-001 - No meaningful automated unit/integration/E2E suite found

- **Severity:** HIGH
- **Evidence:** The repository contains parser/scratch scripts under `artifacts/mobile/scratch`, but no standard Jest/Vitest/Playwright/Detox test suite was identified for user workflows.
- **Impact:** Authentication, payment, routing, responsive behavior, and API failures can regress unnoticed.

### TEST-002 - Authentication flows are untested

- **Severity:** HIGH
- **Missing coverage:** Email/password, Google, phone OTP, backend fallback, Firebase failure, session expiration, logout, remember-me, and refresh.

### TEST-003 - Payment flows are untested

- **Severity:** CRITICAL
- **Missing coverage:** Real order creation, signature verification, duplicate callbacks, cancellation, timeout, database failure, promo verification, and unlock persistence.

### TEST-004 - Test/learning workflows are untested

- **Severity:** HIGH
- **Missing coverage:** Question loading, missing options, timer expiry, navigation, double submit, answer persistence, scoring, explanation, and history.

### TEST-005 - Responsive/a11y visual tests are missing

- **Severity:** MEDIUM
- **Missing coverage:** Mobile portrait/landscape, web breakpoints, keyboard navigation, screen readers, focus, contrast, and form labels.

### TEST-006 - API/database failure tests are missing

- **Severity:** HIGH
- **Missing coverage:** Missing `DATABASE_URL`, DB outages, external API 401/500/timeout, malformed payloads, partial writes, and retries.

### Recommended testing strategy

1. Add unit tests for pure API normalization, score calculation, entitlements, and test configuration.
2. Add web integration tests with a real mocked authentication/payment API.
3. Add Playwright E2E tests for all critical web routes and browser refresh/direct navigation.
4. Add Detox or Maestro E2E tests for mobile auth, onboarding, test, payment, and saved-state flows.
5. Add API integration tests for profile writes, plan reads, order creation, signature verification, and database failure.
6. Add visual regression tests for representative mobile and desktop breakpoints.
7. Add automated accessibility checks and manual keyboard/screen-reader verification.
8. Run dependency and secret scanners in CI.

## L. Cost Optimization

### COST-001 - Groq key and usage lack client-side or server-side controls

- **Severity:** HIGH
- **Evidence:** The Groq key is exposed in client configuration and AI calls may be repeated.
- **Recommended solution:** Move AI behind a server proxy, authenticate each user, enforce per-user quotas/rate limits, cache answers, and stop using AI for deterministic transformations.

### COST-002 - External curriculum API and AI calls may be duplicated

- **Severity:** MEDIUM
- **Evidence:** Content may be refetched on refocus, remount, and separate mobile/web implementations.
- **Recommended solution:** Use React Query/cache keys, server-side caching, and ETags or conditional requests.

### COST-003 - Razorpay test/simulation branches can obscure real usage

- **Severity:** MEDIUM
- **Evidence:** Development activation occurs instead of real transaction processing.
- **Recommended solution:** Use environment-specific payment providers and billing telemetry; block simulation in production builds.

### COST-004 - AI is used for ordinary text rendering and question flows

- **Severity:** INFORMATIONAL
- **Evidence:** Chat/question generation is appropriate for AI, but deterministic parsing, scoring, and bank retrieval do not require AI.
- **Recommended solution:** Keep AI only for meaningful generation/tutoring; use normal parsing/scoring/caching elsewhere.

## M. Technical Debt

### TD-001 - Duplicate implementations across mobile and web

- **Severity:** MEDIUM
- **Affected file/location:** Parallel API/service/context implementations
- **Impact:** Auth, entitlement, and API behavior can diverge.

### TD-002 - Hardcoded fallback business values

- **Severity:** MEDIUM
- **Affected file/location:** Payment and plan UI/API
- **Impact:** Development plans and pricing can leak into production unexpectedly.

### TD-003 - Scratch test scripts committed as application-adjacent code

- **Severity:** LOW
- **Affected file/location:** `artifacts/mobile/scratch`
- **Impact:** Confusion over official test coverage and possible secret leakage if scripts grow.

### TD-004 - Large screens and utility components

- **Severity:** MEDIUM
- **Affected file/location:** Questions PDF, MessageContent, test quiz, subjects
- **Impact:** Review, testing, and regression risk remain high.

### TD-005 - OpenAPI specification does not describe the actual application routes

- **Severity:** MEDIUM
- **Affected file/location:** `lib/api-spec/openapi.yaml`
- **Evidence:** The specification only exposes `/healthz`, while the running API has profile, plans, and payment routes.
- **Impact:** Generated clients and API documentation do not represent the real contract.

### TD-006 - Debug logging and development data in source

- **Severity:** MEDIUM
- **Affected file/location:** API payments route, web test route, payment simulation branches
- **Impact:** Production logs may expose identifiers and production behavior may include test features.

## Issue Classification Summary

### Confirmed critical blockers

- SEC-001 Groq key exposure
- SEC-002 Yunora credentials/JWT exposure
- SEC-003 Razorpay secret exposure
- SEC-005 client-controlled unlocks
- TEST-003 payment testing gap

### Confirmed high-priority defects

- SEC-004 mock web auth
- SEC-006 OAuth implicit flow
- API-003/004 silent database/payment persistence
- API-006 missing database behavior
- DB-001 client-only data
- REL-004 missing web error boundary
- TEST-001/002/004/006 testing gaps
- Forgot-password missing handler
- Web hardcoded test values
- Web fake MCQ options
- Payment simulation branches

## Final Production Readiness Scorecard

| Category | Score | Rationale |
|---|---:|---|
| Functionality | 55 | Substantial features exist, but payment, forgot-password, hardcoded test route, and test options are confirmed defects. |
| Security | 20 | Confirmed exposed credentials/secrets and unsafe entitlement/payment behavior. |
| Performance | NOT VERIFIED | Static structure was reviewed; bundle size and runtime profiling were not executed. |
| Reliability | 35 | Partial-failure and silent-catch patterns plus missing web boundary. |
| API integration | 40 | Multiple integrations exist but contracts and fallback behavior are inconsistent. |
| Data integrity | 25 | Local state dominates and database writes fail silently. |
| Responsive compatibility | NOT VERIFIED | Responsive branches exist but no device/browser matrix was executed. |
| Accessibility | 25 | Basic controls exist, but semantics/focus/labels/contrast are unverified and some controls are incomplete. |
| Testing coverage | 10 | No meaningful standard automated suite was found. |
| Deployment readiness | 30 | TypeScript passes, but secrets, environment handling, production build, SPA routing, and monitoring are unverified. |
| Maintainability | 35 | Large screens, duplicate platforms, fallback values, and unclear API contracts increase debt. |

### Overall readiness

**Overall readiness score: 31/100**

This score reflects confirmed critical security and payment defects, not merely missing polish.

### Severity counts

- **Critical blockers:** 5
- **High-priority issues:** 12
- **Medium-priority issues:** 17
- **Low-priority issues:** 7
- **Informational findings:** 5
- **Unverified areas:** 9

## Audit Limitations

The following areas require live, non-destructive test accounts and separate safe environments:

- Real Firebase account verification and rules
- Live external curriculum API authorization
- Live Razorpay sandbox order/signature verification
- PostgreSQL migrations and writes
- OTP delivery and SMS quotas
- Groq model availability and quota
- Device-specific rendering and orientation
- Browser refresh/deep-link behavior
- Automated accessibility and color contrast
- Production bundle size and runtime performance
- Production monitoring and source maps
- EAS, Vite, and hosting deployment behavior

The audit did not make production API calls that modify data, and no files or database records were changed.
