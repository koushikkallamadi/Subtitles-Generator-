# Padalu contributor guide

## Product and active application

Padalu turns speech in short videos and audio into editable, word-timed captions. The active application is split into the Next.js frontend in `frontend/` and the FastAPI backend in `backend/`.

Root-level `app/`, `store/`, and Node configuration are retained from an earlier prototype. They are not the active application. Make product changes in `frontend/` or `backend/` unless a task explicitly targets the prototype.

## Architecture boundaries

- Frontend routes in `frontend/app/` compose pages and connect feature components to the shared state.
- Reusable interface code is grouped by feature in `frontend/components/` (`generate/`, `style/`, and `brand/`).
- `frontend/lib/` owns API access and pure caption, cue, and project helpers. Keep HTTP request/response mapping at this boundary rather than duplicating it in components.
- `frontend/store/videoStore.ts` owns cross-feature editor state. Keep one-screen interaction state in the component that uses it.
- Backend route handlers live in `backend/app/api/`; they validate requests, apply authorization, call services, and form responses.
- Backend settings and database connection setup live in `backend/app/core/`, `backend/app/database_config.py`, and `backend/app/db.py`. SQLAlchemy models are in `backend/app/models.py`.
- Business and media processing belongs in `backend/app/services/`. Provider-specific transcription adapters live in `services/transcription/` behind the shared provider/manager layer.
- `backend/app/main.py` composes the FastAPI application and startup/shutdown tasks. Avoid putting feature logic there.
- Backend scripts and tests live in `backend/scripts/` and `backend/tests/`. Frontend pure-helper tests live beside the helper in `frontend/lib/`.

The backend supports SQLite for local development and PostgreSQL through `DATABASE_URL` in hosted environments. Do not describe the production database as SQLite-only.

## Change practices

- Preserve behavior and public API contracts during organization or refactoring work. Prefer small, reviewable changes.
- Keep dependencies pointed inward: routes call services; provider adapters implement the provider interface; UI components use the frontend API/domain boundary.
- Keep preview and export styling configuration consistent. Do not duplicate caption-rendering rules across unrelated modules.
- Keep secrets, local `.env` files, media, generated exports, databases, virtual environments, and build output out of version control.
- Do not print or log credentials, tokens, or private user data.
- Run checks appropriate to the changed area and report checks that were not run. Do not claim unverified behavior.

## Local development

- Frontend: `cd frontend; npm run dev`
- Frontend type check: `cd frontend; npx tsc --noEmit`
- Frontend tests: `cd frontend; npm test`
- Backend: `cd backend; .venv\\Scripts\\python -m uvicorn app.main:app --reload --port 8000`
- Backend tests: `cd backend; .venv\\Scripts\\python -m unittest discover -s tests`

See `README.md` for setup and `docs/architecture.md` for the code map and request flow.
