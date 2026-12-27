# ww2-winn — Austin Hunley Winn's World War II letters and manuscript

Standalone copy of the WWII material that lives on https://willwinn.xyz/, kept separate from the family content.
Copied from papiwinn/willwinn@main (commit 48aa8c1). Nothing in papiwinn/willwinn was changed.

Planned hosting: Cloudflare Pages project `ww2-winn` (https://ww2-winn.pages.dev), later https://ww2-winn.org.

## Layout (same URL shape as willwinn.xyz)

| Path | What |
|------|------|
| `/` | Landing page: Letters, Manuscript, Those Who Served, kept separate from the family site |
| `letters/` | Letters by month, `people.html`, `those-who-served.html`, `post/` (post-war notes), `archive/` (plain texts), `images/` |
| `manuscript/` | Chapters 1–20, `man-1.html`, `view.html`, `images/`, and the 13 `images/scans-cleaned/` scans the chapters use |
| `corrections/` | "Submit a Correction" form and shared `config.js` |
| `stories/` | "Add to the Story" form (linked from the letters pages) |
| `photos/` | "Add a Photo" form (linked from the letters pages; uploads go to `letters/images/`) |
| `workers/upload-worker.js` | Upload Worker for ww2-winn and willwinn — see below |

`stories/` and `photos/` were copied because the letters index, People and Those Who Served pages link to them
("Add to the Story", "Add a Photo"). Without them those buttons would break.

Changes from the willwinn copies:
- jsDelivr image URLs now point at `papiwinn/ww2-winn@main` instead of `papiwinn/willwinn@main` (13 images).
- `photos/upload-worker.js` moved to `workers/upload-worker.js` (it is Worker source, not a page).
- README "Live" lines updated. localStorage key names (`willwinn_reviewer`) left as they are.

## Hosting notes (Cloudflare Pages)

- Pages serves `/foo` for `foo.html` and `/dir/` for `dir/index.html`; existing `.html` links keep working. No `_redirects` or `_headers` needed.
- willwinn's `.assetsignore` exists only because willwinn is served by a Worker with static assets (free-plan total size cap), so
  `manuscript/images/scans-cleaned/` is served there through jsDelivr. Pages has no such cap; its limit is 25 MiB per file and
  20,000 files per site. No file here is over 25 MiB (largest is `manuscript/images/19450616.jpg`, about 3.5 MB), so no `.assetsignore` is included.
- Pages build settings: no build command, output directory `/`.

## Forms

- **Corrections** and **Add to the Story** send by email through FormSubmit (`ownerEmail` in `corrections/config.js`, `formEndpoint` empty).
  They do not use the Worker and need no change for the new domain. FormSubmit may check the submitting site; if it rejects the new
  origin, re-confirm or allow it in the FormSubmit settings.
- **Add a Photo** POSTs the file to the Worker `https://icy-dust-9cb5.papiwinn.workers.dev` (`photoEndpoint`).
  The Worker routes uploads from ww2-winn origins to `papiwinn/ww2-winn` `letters/images/`.

**Bio photos**: each of the 55 individual pages in `letters/post/` has a form that POSTs to
`/bio-photo` (`bioPhotoEndpoint`). Photos and metadata are saved only under `letters/post/pending/`,
and FormSubmit emails William a review link. See [`letters/post/pending/README.md`](letters/post/pending/README.md)
for approval and rejection steps. Deploy Worker changes before publishing frontend changes that depend on them.

### Worker configuration

`workers/upload-worker.js` is the willwinn Worker source plus origin-based routing for photo uploads and the pending-only bio photo route:

1. Create a fine-grained GitHub PAT with **Contents: Read and write** on `papiwinn/ww2-winn` only, and add it to the
   icy-dust-9cb5 Worker as secret **`WW2_GITHUB_TOKEN`**. (The existing `GITHUB_TOKEN` is scoped to willwinn only.)
2. Paste `workers/upload-worker.js` into the icy-dust-9cb5 Worker and deploy.
3. Behaviour: if the request `Origin` is `https://ww2-winn.pages.dev`, a `https://<preview>.ww2-winn.pages.dev` preview,
   `https://ww2-winn.org` or `https://www.ww2-winn.org`, the photo and its `submissions.jsonl` line are committed to
   `papiwinn/ww2-winn` `letters/images/`. Every other origin behaves exactly as before (willwinn).
   Optional vars: `WW2_GITHUB_REPO` (default `papiwinn/ww2-winn`), `WW2_ORIGINS` (comma-separated override of the list).
4. CORS: the Worker already answers with `Access-Control-Allow-Origin: *`, so the new origins are accepted without a change.
   If an allowlist is ever added, it must include the four origins above plus the willwinn origins.
5. `/notes`, `/genealogy-portrait` and `/genealogy-vitals` are family-site routes and are unchanged (always willwinn).

Alternative: deploy a separate Worker for ww2-winn with `GITHUB_REPO=papiwinn/ww2-winn` and set `photoEndpoint` here to its URL.
