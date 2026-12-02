# Architecture and code map

## System boundaries

Padalu is a browser application backed by a JSON and media API. The active runtime has two application roots: `frontend/` and `backend/`.

```text
Browser
  frontend/ — Next.js App Router, TypeScript, React, Zustand
      | HTTP/JSON, credentials, audio/video uploads, downloads
      v
  backend/ — FastAPI
      | SQLAlchemy
      v
  SQLite (local) or PostgreSQL (configured with DATABASE_URL)
```

The repository also contains root-level `app/`, `store/`, and Node configuration from an earlier Next.js prototype. These files are retained for history/compatibility and are not imported by the documented active frontend or backend commands. New application work belongs under `frontend/` or `backend/`.

## Request and media flow

1. The frontend keeps the selected source video locally for immediate preview. In the audio-first path, it sends extracted audio to project/transcription APIs; the legacy upload path remains available as a fallback.
2. FastAPI route handlers validate and authorize requests, then delegate media, transcription, project, and export work to backend services.
3. Transcription provider adapters normalize results into timed words. Segmentation builds cues; project and cue records are persisted through SQLAlchemy.
4. The editor reads project/cue data through the frontend API boundary and renders the local preview using the shared caption renderer.
5. Subtitle or video exports are requested through the project API. The backend export service renders video with FFmpeg/libass and serves the resulting artifact through the download route.

Job state in `backend/app/services/jobs.py` is process-local memory. It is not a durable queue, so a process restart loses in-flight job state. This is an operational limitation, distinct from persisted project data.

## Frontend responsibilities

```text
frontend/
  app/                 Route entry points and route-level composition
  components/          Shared UI, grouped by feature
    brand/             Brand presentation components
    generate/          Generation flow controls and cards
    style/             Caption preview, preset picker, fine-tuning, export UI
  lib/                 API boundary, caption/cue/project domain helpers, tests
  store/               Shared Zustand editor/video state
```

- `app/editor/page.tsx` coordinates project loading and editor-level state.
- `components/Timeline.tsx`, `TransportBar.tsx`, `TranscriptTab.tsx`, and `CueCard.tsx` implement the main editing surfaces.
- `components/style/CaptionRenderer.tsx` is the shared browser caption renderer.
- `lib/projects.ts` is the frontend API boundary. Keep URL construction, credentials, and response mapping here instead of repeating them in UI code.
- `lib/captionPresets.ts`, `lib/captionStyle.ts`, and the caption helper modules hold the browser-side caption configuration and layout logic.
- `store/videoStore.ts` owns cross-feature editor state; screen-specific transient UI state stays local to the component that uses it.
- `lib/brand.ts` is the single source for public product metadata.

## Backend responsibilities

```text
backend/app/
  api/                         HTTP route handlers
  core/                        Runtime settings
  services/                    Application and media-processing logic
    transcription/             Provider interface, adapters, routing, timing
  database_config.py           SQLite/PostgreSQL URL normalization and engine creation
  db.py                        SQLAlchemy Base, engine, and session factory
  models.py                    Persistent SQLAlchemy models
  main.py                      FastAPI composition and application lifecycle
backend/scripts/               Migration and developer utilities
backend/tests/                 Backend tests
```

- `api/auth.py` owns Google OAuth callback, session routes, and current-user authentication.
- `api/projects.py` owns project/cue CRUD, media access, export/job lifecycle, and download routes.
- `api/transcribe.py` owns transcription request handling and persisted cue creation.
- `services/transcription/` contains Sarvam, Groq, and local adapters behind a shared result/provider contract; `manager.py` selects configured and fallback providers.
- `services/segmentation.py` constructs cues; `services/transcription/timing.py` handles transcription timing normalization/correction; `services/media.py` handles media probing and conversion; `services/export.py` handles subtitle/video output.
- `services/jobs.py` holds in-memory job state and should remain a lightweight job-state abstraction, not provider or route logic.
- `core/settings.py` is the environment configuration source. `database_config.py` supports local SQLite and hosted PostgreSQL; `DATABASE_PATH` and legacy SQLite `DATABASE_URL` remain compatibility inputs.
- `main.py` wires routers, CORS, startup checks, schema creation, cleanup, and export warm-up. Feature-specific logic belongs in the relevant route or service module.

Keep route handlers thin: parse and validate, apply auth/ownership checks, call services, and shape API responses. Keep provider-specific code in adapters; shared transcription normalization and cue construction should not be copied into route files.

## Change and testing conventions

- Treat `frontend/` and `backend/` as canonical application roots. Do not move the retained prototype unless its removal/migration is explicitly in scope.
- Preserve API contracts and preview/export parity when reorganizing code. Move code only with imports, configuration, and tests updated together.
- Prefer feature-based components and domain-focused helpers. Avoid broad catch-all modules and duplicated API mappings.
- Frontend pure-helper tests live beside the helper as `*.test.mjs`; backend tests live under `backend/tests/`.
- Keep `.env` files, media, exports, database files, virtual environments, and build output out of version control.

## Local checks

From `frontend/`:

```powershell
npx tsc --noEmit
npm test
npm run lint
```

From `backend/`:

```powershell
.venv\Scripts\python -m unittest discover -s tests
```
