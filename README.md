# Padalu

**Turn spoken words into editable, time-aligned captions.**

Padalu is a short-form video captioning studio built for Indian languages and creator workflows. It combines speech transcription, word-timed subtitle editing, live caption styling, and FFmpeg video export in one browser-based editor.

| Frontend | Backend | Media | Data |
| --- | --- | --- | --- |
| Next.js 14 · React 18 · TypeScript | FastAPI · Python · SQLAlchemy | FFmpeg · libass | SQLite locally · PostgreSQL when configured |

## What you can do

- Start with a video and generate editable, timed subtitle cues from speech.
- Work with Hindi, English, Urdu, Tamil, Marathi, Telugu, Kannada, Malayalam, Bengali, Gujarati, Punjabi, and Odia. The language picker also offers auto-detect.
- Choose Roman-script captioning (including Hinglish and Tenglish) or native-script output where supported by the selected transcription provider.
- Refine captions in the transcript and timeline editor, preview styles over the video, and adjust caption position and appearance.
- Download SRT and WebVTT subtitle files, or export a burned-in MP4, including a green-screen caption layer.
- Sign in with Google to work with saved projects and account credits.

## How it works

```text
Choose video
    │
    ├─ Browser extracts compact audio for the audio-first flow
    └─ Full-video upload remains available as a fallback
            │
            ▼
FastAPI transcription routes ──► Sarvam / Groq / local Whisper adapters
            │                           │
            │                           └─ Romanization can use Groq
            ▼
Timed words ──► cue segmentation ──► project and cue storage
                                          │
                                          ▼
                          Next.js editor and live preview
                                          │
                         ┌────────────────┴─────────────┐
                         ▼                              ▼
                  SRT / WebVTT                  FFmpeg + libass
                                                  MP4 export
```

The browser keeps the source video local for preview and uploads it for video export. A saved project keeps its subtitles, but the local video must be selected again after opening that project in a fresh browser session. Transcription providers are selected through backend configuration, with fallback providers where configured.

## Architecture

The active application has two roots. The root-level `app/`, `store/`, and Node configuration are an earlier prototype retained in the repository; normal development and deployment use `frontend/` and `backend/`.

```text
.
├── frontend/
│   ├── app/                 Next.js routes and page composition
│   ├── components/          Editor, generation, transcript, timeline, style UI
│   ├── lib/                 API client and caption/cue/project domain helpers
│   ├── public/fonts/        Browser caption font assets
│   └── store/               Shared Zustand editor state
├── backend/
│   ├── app/api/             Auth, project/media, and transcription routes
│   ├── app/core/            Environment-backed settings
│   ├── app/services/        Media, segmentation, jobs, and FFmpeg export
│   │   └── transcription/  Provider adapters, timing, and romanization
│   ├── fonts/               Fonts bundled for subtitle export
│   ├── scripts/             Database migration and developer utilities
│   └── tests/               Backend tests
└── docs/                    Architecture and contributor notes
```

Route handlers validate and authorize requests, then call service modules. Transcription providers implement a shared adapter interface. SQLAlchemy models persist users, projects, subtitle cues, and export feedback. SQLite is supported for local development; PostgreSQL is supported through backend configuration. Export-job state is held in process memory, not a durable queue.

See [the architecture and code map](docs/architecture.md) for module responsibilities and request flow.

## Technology

| Area | Implementation |
| --- | --- |
| Web app | Next.js App Router 14, React 18, TypeScript, Tailwind CSS |
| Client state | Zustand |
| API | FastAPI, Pydantic settings, SQLAlchemy |
| Database drivers | SQLite and PostgreSQL via psycopg |
| Speech transcription | Configurable Sarvam, Groq Whisper, or local Whisper provider paths |
| Romanization | Groq-backed word conversion when Roman output is selected |
| Video and subtitle export | FFmpeg with libass; bundled fonts include Poppins, Montserrat ExtraBold, and Noto Sans Telugu |
| Authentication | Google OAuth flow with a signed session cookie |
| Hosting setup | Vercel frontend and Render Docker backend configuration |

## Run locally (Windows PowerShell)

You need Node.js/npm, Python 3.12+, and FFmpeg available to the backend. Open two terminals at the repository root.

### 1. Start the backend

```powershell
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
```

Set only the credentials and local settings you need in your private `backend/.env`, then run:

```powershell
.venv\Scripts\python -m uvicorn app.main:app --reload --port 8000
```

The backend health endpoint is `http://localhost:8000/health`.

### 2. Start the frontend

```powershell
cd frontend
npm install
Copy-Item .env.example .env.local
npm run dev
```

Open `http://localhost:3000`. In local development, the frontend API client falls back to `http://localhost:8000` if `NEXT_PUBLIC_API_URL` is unset. For deployment, set it to the public backend address.

### Configuration and secrets

- Backend variable names and descriptions are listed in [`backend/.env.example`](backend/.env.example).
- Frontend configuration is listed in [`frontend/.env.example`](frontend/.env.example).
- Keep real credentials only in untracked local environment files or your hosting provider’s secret settings. Never paste secret values into this README, source control, screenshots, or logs.
- Google sign-in and hosted transcription require the corresponding credentials to be configured. No credentials are included in this repository guide.

## API map

The backend exposes these route groups (all project and export routes require the relevant authenticated user):

| Routes | Purpose |
| --- | --- |
| `GET /health` | Service health check |
| `GET /auth/google/login`, `GET /auth/google/callback`, `GET /auth/me`, `POST /auth/logout` | Google sign-in and session lifecycle |
| `POST /projects`, `POST /projects/audio-first`, `GET/PATCH/DELETE /projects/{id}` | Create and manage projects |
| `GET/PUT /projects/{id}/cues` | Read and save subtitle cues |
| `POST /transcribe`, `GET /jobs/{id}` | Start transcription and read job status |
| `POST /projects/{id}/export/{kind}` and `/upload` | Start video or green-screen export |
| `GET /projects/{id}/export/{kind}/download`, `GET /media/{id}` | Download generated media or access project media |
| `POST /jobs/{id}/cancel`, `POST /projects/{id}/export-feedback` | Cancel a job and submit export feedback |

## Quality checks

Run frontend checks from `frontend/`:

```powershell
npx tsc --noEmit
npm test
npm run lint
npm run build
```

Run backend tests from `backend/`:

```powershell
.venv\Scripts\python -m unittest discover -s tests
```

## Deployment overview

- **Frontend:** deploy `frontend/` on Vercel with `npm run build`; configure `NEXT_PUBLIC_API_URL` with the backend’s public address.
- **Backend:** deploy with [`backend/Dockerfile`](backend/Dockerfile) on Render. Configure the environment variables from `backend/.env.example`, including the frontend origin for CORS and a PostgreSQL URL for persistent hosted data. Use `/health` as the health check path.
- **Media:** the backend requires FFmpeg/libass and the bundled subtitle fonts for burned-in exports. Local temporary files and export artifacts use the configured data directories; hosted persistence and retention depend on the selected storage and database setup.

## Operational notes

- The configured default upload limit is 100 MB and the default maximum video duration is 240 seconds; deployment settings can change these values.
- Browser-side audio extraction uses Web Audio decoding for files up to about 300 MB. Unsupported codecs, memory limits, and browser/device support can trigger the full-upload fallback.
- Export work is limited to one FFmpeg export at a time per backend process. Job state and local media artifacts are not a durable distributed queue or object-storage service.

These notes describe the current implementation and configuration defaults; actual provider availability and deployment behavior depend on the environment you configure.
