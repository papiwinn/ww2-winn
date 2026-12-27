/**
 * Cloudflare Worker for willwinn (icy-dust-9cb5) AND the standalone WWII site ww2-winn.
 * Upload Worker for both sites. Deploy updates before publishing dependent frontend changes.
 *
 *   POST /bio-photo             → letters/post/pending/<slug>/ (ww2-winn, pending review only)
 *   POST /                      → photo upload → letters/images/
 *   GET|POST /notes             → family album notes → other-photos/notes.json   (willwinn only)
 *   POST /genealogy-portrait    → gallery (+ primary if none) + contributions.json (willwinn only)
 *   POST /genealogy-vitals      → contributions.json (UNVERIFIED on person pages)  (willwinn only)
 *
 * Photo uploads are routed by the browser Origin header:
 *   Origin in WW2_ORIGINS  → repo WW2_GITHUB_REPO (default papiwinn/ww2-winn), token WW2_GITHUB_TOKEN
 *   anything else          → repo GITHUB_REPO (default papiwinn/willwinn), token GITHUB_TOKEN (unchanged)
 *
 * Secrets: GITHUB_TOKEN (Contents Read/Write on papiwinn/willwinn)
 *          WW2_GITHUB_TOKEN (Contents Read/Write on papiwinn/ww2-winn)
 * Optional: GITHUB_REPO, IMAGES_PATH, NOTES_PATH, WW2_GITHUB_REPO, WW2_ORIGINS
 *
 * Vitals show on person pages as UNVERIFIED (attributed). Portraits publish to
 * genealogy/images/{slug}/gallery/ for the bottom grid; first image may also
 * become the hero at genealogy/images/{slug}.jpg if none exists. Email notifies William.
 *
 * config.js:
 *   photoEndpoint / albumNotesEndpoint / genealogyPortraitEndpoint / genealogyVitalsEndpoint / bioPhotoEndpoint
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/bio-photo") {
      return handleBioPhoto(request, env);
    }
    if (path === "/notes" || path.endsWith("/notes")) {
      return handleAlbumNotes(request, env);
    }
    if (path === "/genealogy-portrait" || path.endsWith("/genealogy-portrait")) {
      return handleGenealogyPortrait(request, env);
    }
    if (path === "/genealogy-vitals" || path.endsWith("/genealogy-vitals")) {
      return handleGenealogyVitals(request, env);
    }
    return handlePhotoUpload(request, env);
  },
};

async function handlePhotoUpload(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors() });
  }
  if (request.method !== "POST") {
    return json({ error: "POST only (use /notes for album notes)" }, 405);
  }

  const target = photoTarget(request, env);
  if (target.error) return json({ error: target.error }, 500);
  const repo = target.repo;
  const token = target.token;
  const imagesPath = (env.IMAGES_PATH || "letters/images").replace(/\/$/, "");

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Expected multipart form data" }, 400);
  }

  const file = form.get("attachment");
  if (!file || typeof file === "string" || !file.size) {
    return json({ error: "Missing photo file (attachment)" }, 400);
  }
  if (file.size > 5 * 1024 * 1024) {
    return json({ error: "File larger than 5 MB" }, 400);
  }

  const person = String(form.get("person_name") || "").trim();
  const photoDate = String(form.get("photo_date") || "").trim();
  const photoLocation = String(form.get("photo_location") || "").trim();
  const uid = String(form.get("uid") || "").trim();
  const submittedAt = String(form.get("submitted_at") || new Date().toISOString()).trim();
  const userId = String(form.get("user_id") || "").trim();
  const reviewerName = String(form.get("name") || "").trim();
  const reviewerEmail = String(form.get("email") || "").trim();

  if (!person || !photoDate || !photoLocation) {
    return json({ error: "Missing person_name, photo_date, or photo_location" }, 400);
  }

  const ext = extFromFile(file);
  let base = filenameBase(photoDate, person, photoLocation);
  let path = imagesPath + "/" + base + ext;

  const exists = await githubGet(repo, path, token);
  if (exists) {
    const letters = "abcdefghijklmnopqrstuvwxyz";
    let placed = false;
    for (const L of letters) {
      const candidate = imagesPath + "/" + base + L + ext;
      if (!(await githubGet(repo, candidate, token))) {
        path = candidate;
        base = base + L;
        placed = true;
        break;
      }
    }
    if (!placed) {
      path = imagesPath + "/" + base + "-" + (uid || crypto.randomUUID()).slice(0, 8) + ext;
    }
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentB64 = btoa(chunk(bytes));

  const commitMessage =
    "Add photo: " + person + " (" + photoDate + ")\n\n" +
    "Submitted via Add a Photo form.\n" +
    "Location: " + photoLocation + "\n" +
    "Reviewer: " + reviewerName + " <" + reviewerEmail + ">\n" +
    "uid: " + uid;

  const put = await fetch(
    "https://api.github.com/repos/" + repo + "/contents/" + path,
    {
      method: "PUT",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "User-Agent": "willwinn-photo-upload",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({
        message: commitMessage,
        content: contentB64,
        branch: "main",
      }),
    }
  );

  if (!put.ok) {
    const detail = (await put.text()).slice(0, 400);
    return json({ error: "GitHub " + put.status, detail }, 502);
  }

  const body = await put.json();
  const metaPath = imagesPath + "/submissions.jsonl";
  const metaLine = JSON.stringify({
    path,
    person_name: person,
    photo_date: photoDate,
    photo_location: photoLocation,
    uid,
    submitted_at: submittedAt,
    user_id: userId,
    name: reviewerName,
    email: reviewerEmail,
    html_url: body.content && body.content.html_url,
  }) + "\n";

  try {
    const existing = await githubGet(repo, metaPath, token);
    let prev = "";
    let sha;
    if (existing && existing.content) {
      prev = b64ToUtf8(existing.content);
      sha = existing.sha;
    }
    const metaPayload = {
      message: "Log photo submission " + path,
      content: utf8ToB64(prev + metaLine),
      branch: "main",
    };
    if (sha) metaPayload.sha = sha;
    await fetch("https://api.github.com/repos/" + repo + "/contents/" + metaPath, {
      method: "PUT",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "User-Agent": "willwinn-photo-upload",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify(metaPayload),
    });
  } catch (_) {}

  return json({
    ok: true,
    path,
    html_url: body.content && body.content.html_url,
    download_url: body.content && body.content.download_url,
  }, 200);
}


async function handleGenealogyPortrait(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors() });
  }
  if (request.method !== "POST") {
    return json({ error: "POST only" }, 405);
  }

  const token = env.GITHUB_TOKEN;
  if (!token) return json({ error: "Server not configured (missing GITHUB_TOKEN)" }, 500);

  const repo = env.GITHUB_REPO || "papiwinn/willwinn";

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Expected multipart form data" }, 400);
  }

  const file = form.get("attachment");
  if (!file || typeof file === "string" || !file.size) {
    return json({ error: "Missing photo file (attachment)" }, 400);
  }
  if (file.size > 5 * 1024 * 1024) {
    return json({ error: "File larger than 5 MB" }, 400);
  }

  const personSlug = String(form.get("person_slug") || "hub").trim().replace(/[^a-z0-9_-]/gi, "-");
  const personName = String(form.get("person_name") || personSlug).trim();
  const note = String(form.get("note") || "").trim();
  const uid = String(form.get("uid") || "").trim();
  const submittedAt = String(form.get("submitted_at") || new Date().toISOString()).trim();
  const reviewerName = String(form.get("name") || "").trim();
  const reviewerEmail = String(form.get("email") || "").trim();

  if (!reviewerName || !reviewerEmail) {
    return json({ error: "Missing reviewer name/email" }, 400);
  }
  if (personSlug === "hub") {
    return json({ error: "Pick a person page to attach a portrait (not the hub)" }, 400);
  }

  const ext = extFromFile(file);
  const stamp = submittedAt.replace(/[^0-9]/g, "").slice(0, 14) || Date.now().toString();
  const short = (uid || crypto.randomUUID()).slice(0, 8);
  const galleryName = stamp + "-" + short + ext;
  const galleryPath = "genealogy/images/" + personSlug + "/gallery/" + galleryName;
  const primaryPath = "genealogy/images/" + personSlug + ".jpg";

  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentB64 = btoa(chunk(bytes));

  const putFile = async (path, message) => {
    const put = await fetch(
      "https://api.github.com/repos/" + repo + "/contents/" + path,
      {
        method: "PUT",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
          "User-Agent": "willwinn-genealogy-portrait",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: JSON.stringify({ message, content: contentB64, branch: "main" }),
      }
    );
    if (!put.ok) {
      const detail = (await put.text()).slice(0, 400);
      throw new Error("GitHub " + put.status + " " + detail);
    }
    return put.json();
  };

  let becamePrimary = false;
  const primaryExists = await githubGet(repo, primaryPath, token);
  // also treat other common primary extensions as existing hero
  let hasHero = !!primaryExists;
  if (!hasHero) {
    for (const e of [".jpeg", ".png", ".webp"]) {
      if (await githubGet(repo, "genealogy/images/" + personSlug + e, token)) {
        hasHero = true;
        break;
      }
    }
  }

  try {
    await putFile(
      galleryPath,
      "Genealogy gallery photo: " + personName + "\n\n" +
        "slug: " + personSlug + "\n" +
        "By: " + reviewerName + " <" + reviewerEmail + ">\n" +
        (note ? "Note: " + note + "\n" : "")
    );
    if (!hasHero) {
      // store hero as .jpg path even if upload was png/webp — keep original ext if not jpg
      const heroPath = ext.toLowerCase() === ".jpg" || ext.toLowerCase() === ".jpeg"
        ? primaryPath
        : "genealogy/images/" + personSlug + ext;
      await putFile(
        heroPath,
        "Genealogy primary portrait: " + personName + " (first upload)\n\nBy: " + reviewerName
      );
      becamePrimary = true;
    }
  } catch (err) {
    return json({ error: String(err.message || err) }, 502);
  }

  const portraitEntry = {
    id: crypto.randomUUID(),
    src: "images/" + personSlug + "/gallery/" + galleryName,
    name: reviewerName,
    email: reviewerEmail,
    note,
    uid,
    submitted_at: submittedAt,
    became_primary: becamePrimary,
  };

  try {
    await mergeContribution(repo, personSlug, { portraits: [portraitEntry] }, token);
  } catch (_) {}

  return json({
    ok: true,
    published: true,
    gallery_path: galleryPath,
    became_primary: becamePrimary,
    portrait: portraitEntry,
  }, 200);
}

async function handleGenealogyVitals(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors() });
  }
  if (request.method !== "POST") {
    return json({ error: "POST only" }, 405);
  }

  const token = env.GITHUB_TOKEN;
  if (!token) return json({ error: "Server not configured (missing GITHUB_TOKEN)" }, 500);

  const repo = env.GITHUB_REPO || "papiwinn/willwinn";

  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Expected JSON body" }, 400);
  }

  const personSlug = String(payload.person_slug || "").trim();
  const entry = {
    id: payload.id || crypto.randomUUID(),
    status: "unverified",
    label: "UNVERIFIED - family submission (not FACT until William promotes)", // ASCII only
    person_slug: personSlug,
    person_name: payload.person_name || "",
    page_url: payload.page_url || "",
    dob: payload.dob || "",
    dod: payload.dod || "",
    birthplace: payload.birthplace || "",
    death_place: payload.death_place || "",
    marriage_date: payload.marriage_date || "",
    marriage_place: payload.marriage_place || "",
    marriage_spouse: payload.marriage_spouse || "",
    other: payload.other || "",
    uid: payload.uid || "",
    name: payload.name || "",
    email: payload.email || "",
    submitted_at: payload.submitted_at || new Date().toISOString(),
  };

  if (!entry.person_slug || !entry.name || !entry.email) {
    return json({ error: "Missing person_slug, name, or email" }, 400);
  }

  try {
    await mergeContribution(repo, personSlug, { vitals: [entry] }, token);
  } catch (err) {
    return json({ error: String(err.message || err) }, 502);
  }

  return json({ ok: true, published: true, status: "unverified", entry }, 200);
}

async function mergeContribution(repo, personSlug, patch, token) {
  const path = "genealogy/data/contributions.json";
  const existing = await githubGet(repo, path, token);
  let data = {};
  if (existing) {
    const raw = await readExistingText(existing, token);
    try {
      data = JSON.parse(raw || "{}") || {};
    } catch {
      data = {};
    }
  }
  if (!data[personSlug]) data[personSlug] = { vitals: [], portraits: [] };
  if (!Array.isArray(data[personSlug].vitals)) data[personSlug].vitals = [];
  if (!Array.isArray(data[personSlug].portraits)) data[personSlug].portraits = [];
  if (patch.vitals) data[personSlug].vitals = data[personSlug].vitals.concat(patch.vitals);
  // Self-heal: any stored label with non-ASCII (old mojibake) is reset to plain ASCII.
  Object.keys(data).forEach(function (k) {
    const blk = data[k];
    if (!blk || !Array.isArray(blk.vitals)) return;
    blk.vitals.forEach(function (v) {
      if (v && typeof v.label === "string" && /[^\x00-\x7f]/.test(v.label)) {
        v.label = v.status === "verified"
          ? "VERIFIED - promoted to FACT by William"
          : "UNVERIFIED - family submission (not FACT until William promotes)";
      }
    });
  });
  if (patch.portraits) data[personSlug].portraits = data[personSlug].portraits.concat(patch.portraits);

  const sha = existing && existing.sha ? existing.sha : null;
  const putBody = {
    message: "Genealogy contributions update: " + personSlug,
    content: utf8ToB64(JSON.stringify(data, null, 2) + "\n"),
    branch: "main",
  };
  if (sha) putBody.sha = sha;

  const put = await fetch(
    "https://api.github.com/repos/" + repo + "/contents/" + path,
    {
      method: "PUT",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "User-Agent": "willwinn-genealogy",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify(putBody),
    }
  );
  if (!put.ok) {
    const detail = (await put.text()).slice(0, 400);
    throw new Error("GitHub " + put.status + " " + detail);
  }
}

async function readExistingText(existing, token) {
  if (existing.content && existing.encoding === "base64") {
    try {
      return b64ToUtf8(existing.content);
    } catch {
      return "";
    }
  }
  if (existing.download_url) {
    const res = await fetch(existing.download_url, {
      headers: {
        Authorization: "Bearer " + token,
        "User-Agent": "willwinn-genealogy",
        Accept: "application/vnd.github.raw",
      },
    });
    if (res.ok) return await res.text();
  }
  return "";
}

async function appendJsonl(repo, path, line, token, message) {
  const existing = await githubGet(repo, path, token);
  let prev = "";
  let sha;
  if (existing && existing.content) {
    prev = b64ToUtf8(existing.content);
    sha = existing.sha;
  } else if (existing && existing.download_url) {
    const res = await fetch(existing.download_url, {
      headers: {
        Authorization: "Bearer " + token,
        "User-Agent": "willwinn-genealogy",
        Accept: "application/vnd.github.raw",
      },
    });
    if (res.ok) prev = await res.text();
    sha = existing.sha;
  }
  const metaPayload = {
    message: message || ("Append " + path),
    content: utf8ToB64(prev + line),
    branch: "main",
  };
  if (sha) metaPayload.sha = sha;
  await fetch("https://api.github.com/repos/" + repo + "/contents/" + path, {
    method: "PUT",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "User-Agent": "willwinn-genealogy",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify(metaPayload),
  });
}

async function handleAlbumNotes(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors() });
  }

  const token = env.GITHUB_TOKEN;
  if (!token) return json({ error: "Server not configured (missing GITHUB_TOKEN)" }, 500);

  const repo = env.GITHUB_REPO || "papiwinn/willwinn";
  const notesPath = env.NOTES_PATH || "other-photos/notes.json";

  if (request.method === "GET") {
    const notes = await readNotes(repo, notesPath, token);
    return json({ ok: true, notes }, 200);
  }

  if (request.method !== "POST") {
    return json({ error: "GET or POST only" }, 405);
  }

  let photoId = "";
  let text = "";
  let uid = "";
  let name = "";
  let email = "";
  let submittedAt = new Date().toISOString();

  const ct = request.headers.get("content-type") || "";
  try {
    if (ct.indexOf("application/json") >= 0) {
      const body = await request.json();
      photoId = String(body.photo_id || body.photoId || "").trim();
      text = String(body.text || body.note || "").trim();
      uid = String(body.uid || body.user_id || "").trim();
      name = String(body.name || "").trim();
      email = String(body.email || "").trim();
      if (body.submitted_at) submittedAt = String(body.submitted_at).trim();
    } else {
      const form = await request.formData();
      photoId = String(form.get("photo_id") || "").trim();
      text = String(form.get("text") || form.get("note") || "").trim();
      uid = String(form.get("uid") || form.get("user_id") || "").trim();
      name = String(form.get("name") || "").trim();
      email = String(form.get("email") || "").trim();
      const sa = form.get("submitted_at");
      if (sa) submittedAt = String(sa).trim();
    }
  } catch {
    return json({ error: "Could not parse body" }, 400);
  }

  if (!photoId || !text) {
    return json({ error: "photo_id and text are required" }, 400);
  }
  if (text.length > 4000) {
    return json({ error: "Note too long (max 4000 characters)" }, 400);
  }
  if (!name || !email) {
    return json({ error: "name and email are required (sign in first)" }, 400);
  }

  const note = {
    id: crypto.randomUUID(),
    photo_id: photoId,
    text,
    name,
    email,
    uid: uid || "",
    submitted_at: submittedAt,
  };

  const existing = await githubGet(repo, notesPath, token);
  let notes = await decodeNotesPayload(existing, token);
  const sha = existing && existing.sha ? existing.sha : null;
  notes.push(note);

  const contentB64 = utf8ToB64(JSON.stringify(notes, null, 2) + "\n");
  const putBody = {
    message: "Add album note on " + photoId + " by " + name,
    content: contentB64,
    branch: "main",
  };
  if (sha) putBody.sha = sha;

  const put = await fetch(
    "https://api.github.com/repos/" + repo + "/contents/" + notesPath,
    {
      method: "PUT",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "User-Agent": "willwinn-album-notes",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify(putBody),
    }
  );

  if (!put.ok) {
    const detail = (await put.text()).slice(0, 400);
    return json({ error: "GitHub " + put.status, detail }, 502);
  }

  return json({ ok: true, note, notes }, 200);
}

async function decodeNotesPayload(existing, token) {
  if (!existing) return [];
  let raw = "";
  if (existing.content && existing.encoding === "base64") {
    try {
      raw = b64ToUtf8(existing.content);
    } catch {
      raw = "";
    }
  } else if (existing.download_url) {
    const res = await fetch(existing.download_url, {
      headers: {
        Authorization: "Bearer " + token,
        "User-Agent": "willwinn-album-notes",
        Accept: "application/vnd.github.raw",
      },
    });
    if (!res.ok) return [];
    raw = await res.text();
  } else {
    return [];
  }
  try {
    const notes = JSON.parse(raw || "[]");
    return Array.isArray(notes) ? notes : [];
  } catch {
    return [];
  }
}

async function readNotes(repo, path, token) {
  const existing = await githubGet(repo, path, token);
  return decodeNotesPayload(existing, token);
}

// Origins of the standalone WWII site. Photo uploads from these origins are
// committed to papiwinn/ww2-winn instead of papiwinn/willwinn.
const DEFAULT_WW2_ORIGINS = [
  "https://ww2-winn.pages.dev",
  "https://ww2-winn.org",
  "https://www.ww2-winn.org",
];

function photoTarget(request, env) {
  const origin = request.headers.get("Origin") || "";
  const ww2 = env.WW2_ORIGINS
    ? String(env.WW2_ORIGINS).split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_WW2_ORIGINS;
  // Preview deployments: https://<hash>.ww2-winn.pages.dev
  const isPreview = /^https:\/\/[a-z0-9-]+\.ww2-winn\.pages\.dev$/.test(origin);
  if (ww2.indexOf(origin) !== -1 || isPreview) {
    const token = env.WW2_GITHUB_TOKEN;
    if (!token) return { error: "Server not configured (missing WW2_GITHUB_TOKEN)" };
    return { repo: env.WW2_GITHUB_REPO || "papiwinn/ww2-winn", token };
  }
  const token = env.GITHUB_TOKEN;
  if (!token) return { error: "Server not configured (missing GITHUB_TOKEN)" };
  return { repo: env.GITHUB_REPO || "papiwinn/willwinn", token };
}

function cors() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
  };
}
function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", ...cors() },
  });
}
function slug(s) {
  return String(s)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 40) || "photo";
}
function filenameBase(date, person, location) {
  const d = String(date).replace(/[^\d]/g, "");
  const datePart = d.length >= 4 ? d.slice(0, 8) : slug(date);
  return datePart + "-" + slug(person) + "-" + slug(location);
}
function extFromFile(file) {
  const name = (file.name || "").toLowerCase();
  const m = name.match(/\.(jpe?g|png|gif|webp)$/);
  if (m) return "." + m[1].replace("jpeg", "jpg");
  const t = (file.type || "").toLowerCase();
  if (t.indexOf("png") >= 0) return ".png";
  if (t.indexOf("webp") >= 0) return ".webp";
  if (t.indexOf("gif") >= 0) return ".gif";
  return ".jpg";
}
async function githubGet(repo, path, token) {
  const res = await fetch("https://api.github.com/repos/" + repo + "/contents/" + path, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "User-Agent": "willwinn-photo-upload",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (res.status === 404) return null;
  if (!res.ok) return null;
  return res.json();
}
function chunk(bytes) {
  const out = [];
  const size = 0x8000;
  for (let i = 0; i < bytes.length; i += size) {
    out.push(String.fromCharCode.apply(null, bytes.subarray(i, i + size)));
  }
  return out.join("");
}

/* UTF-8-safe base64 helpers. GitHub's contents API returns base64 of UTF-8 bytes;
 * atob() alone yields one Latin-1 char per byte, and re-encoding that with
 * encodeURIComponent double-encodes every non-ASCII char on each write
 * (the cascading "Ã¢Â€Â”" mojibake in contributions.json / notes.json). */
function b64ToUtf8(b64) {
  const bin = atob(String(b64 || "").replace(/\n/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}
function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(String(str));
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}


// Bio photos: pending review only. This route never changes a bio page or publishes a photo.
// The repository is public, so contact email addresses are sent only in the notification email.
const BIO_PEOPLE = {
  "a-v-winn": "A. V. Winn",
  "alexander-alexion": "Alexander Alexion",
  "armstrong": "Armstrong",
  "beattie": "Beattie",
  "boly": "Boly",
  "c-a-rowe": "C. A. Rowe",
  "caunce": "Caunce",
  "clifford": "Clifford",
  "col-roberts": "Col. Roberts",
  "couell": "Couell",
  "czajkoski": "Czajkoski",
  "e-a-cook": "E. A. Cook",
  "ferdman": "Ferdman",
  "frank-bonds-s-boy": "Frank Bonds's boy",
  "g-j-fiegel": "G. J. Fiegel",
  "george-phillips": "George Phillips",
  "harvey-kinney": "Harvey Kinney",
  "ira-cutrell": "Ira Cutrell",
  "jack-sides": "Jack Sides",
  "jesse-acombs": "Jesse Acombs",
  "john-bishop": "John Bishop",
  "john-d-wynne": "John D. Wynne",
  "johnny-doganges": "Johnny Doganges",
  "k-g-smith": "K. G. Smith",
  "l-e-binder": "L. E. Binder",
  "leon-l-lowry": "Leon L. Lowry",
  "lieutenant-finnigan": "Lieutenant Finnigan",
  "lt-hicks": "Lt. Hicks",
  "lt-john-handwerker": "Lt. John Handwerker",
  "lucas": "Lucas",
  "major-maley": "Major Maley",
  "mcknight": "McKnight",
  "meszaros": "Meszaros",
  "mieler": "Mieler",
  "morey": "Morey",
  "mr-albert-hutchinson": "Mr. Albert Hutchinson",
  "munoz": "Munoz",
  "p-f-butler": "P. F. Butler",
  "parry": "Parry",
  "paul-s-mcbride": "Paul S. McBride",
  "philly": "Philly",
  "robert-winn": "Robert Winn",
  "sgt-dyckl": "Sgt. Dyckl",
  "sgt-smith": "Sgt. Smith",
  "t-n-daniels": "T. N. Daniels",
  "turner": "Turner",
  "w-e-cutrer": "W. E. Cutrer",
  "w-f-jones": "W. F. Jones",
  "wagaman": "Wagaman",
  "waits-sampson": "Waits Sampson",
  "warren-d-withee": "Warren D. Withee",
  "weinrich": "Weinrich",
  "william-hutchinson": "William Hutchinson",
  "winzer": "Winzer",
  "woolson": "Woolson"
};
const BIO_MAX_BYTES = 5 * 1024 * 1024;

function bioImageType(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return { ext: ".jpg", type: "image/jpeg" };
  if (b.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => b[i] === v))
    return { ext: ".png", type: "image/png" };
  const ascii = (a, z) => String.fromCharCode(...b.subarray(a, z));
  if (b.length >= 6 && ["GIF87a", "GIF89a"].includes(ascii(0, 6)))
    return { ext: ".gif", type: "image/gif" };
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP")
    return { ext: ".webp", type: "image/webp" };
  return null;
}

async function handleBioPhoto(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = env.WW2_ORIGINS
    ? String(env.WW2_ORIGINS).split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_WW2_ORIGINS;
  const isAllowed = allowed.includes(origin) || /^https:\/\/[a-z0-9-]+\.ww2-winn\.pages\.dev$/.test(origin);
  const respond = (obj, status = 200) => {
    const headers = {
      "Content-Type": "application/json",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept",
      "Cache-Control": "no-store",
      "Vary": "Origin",
    };
    if (isAllowed) headers["Access-Control-Allow-Origin"] = origin;
    return new Response(status === 204 ? null : JSON.stringify(obj), { status, headers });
  };

  if (request.method === "GET") {
    return respond({ service: "ww2-bio-photo", pending_only: true, configured: !!env.WW2_GITHUB_TOKEN, max_bytes: BIO_MAX_BYTES });
  }
  if (!isAllowed) return respond({ error: "This website is not allowed to submit bio photos." }, 403);
  if (request.method === "OPTIONS") return respond(null, 204);
  if (request.method !== "POST") return respond({ error: "POST only" }, 405);

  const token = env.WW2_GITHUB_TOKEN;
  const repo = env.WW2_GITHUB_REPO || "papiwinn/ww2-winn";
  if (!token) return respond({ error: "Photo submissions are not available right now. Please try again later." }, 503);

  const maxRequest = BIO_MAX_BYTES + 64 * 1024;
  if (Number(request.headers.get("Content-Length") || 0) > maxRequest)
    return respond({ error: "File larger than 5 MB." }, 413);

  let form;
  try {
    // Bound the request even when Content-Length is absent.
    if (!request.body) return respond({ error: "Expected multipart form data." }, 400);
    const reader = request.body.getReader();
    const parts = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxRequest) {
        await reader.cancel();
        return respond({ error: "File larger than 5 MB." }, 413);
      }
      parts.push(value);
    }
    form = await new Response(new Blob(parts), {
      headers: { "Content-Type": request.headers.get("Content-Type") || "" },
    }).formData();
  } catch {
    return respond({ error: "Expected multipart form data." }, 400);
  }

  if (form.get("website")) return respond({ error: "Could not accept this submission." }, 400);

  const field = (key) => {
    const v = form.get(key);
    return typeof v === "string" ? v.trim() : "";
  };
  const personSlug = field("person_slug");
  if (!Object.prototype.hasOwnProperty.call(BIO_PEOPLE, personSlug))
    return respond({ error: "Unknown biography page." }, 400);

  const name = field("name");
  const relationship = field("relationship");
  const caption = field("caption");
  if (!name || !relationship)
    return respond({ error: "Please enter your name and your relationship to this person." }, 400);
  if (name.length > 120 || relationship.length > 120 || caption.length > 1000)
    return respond({ error: "One or more fields are too long." }, 400);

  const file = form.get("attachment");
  if (!file || typeof file === "string" || !file.size)
    return respond({ error: "Please choose a photo." }, 400);
  if (file.size > BIO_MAX_BYTES)
    return respond({ error: "File larger than 5 MB." }, 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const image = bioImageType(bytes);
  if (!image)
    return respond({ error: "Please upload a JPEG, PNG, GIF, or WebP image." }, 415);

  const id = crypto.randomUUID();
  const submittedAt = new Date().toISOString();
  const stamp = submittedAt.replace(/[^0-9]/g, "").slice(0, 14);
  const path = "letters/post/pending/" + personSlug + "/" + stamp + "-" + id + image.ext;
  const metaPath = "letters/post/pending/submissions.jsonl";
  const htmlUrl = "https://github.com/" + repo + "/blob/main/" + path;
  const metadata = {
    id,
    status: "pending",
    path,
    person_slug: personSlug,
    person_name: BIO_PEOPLE[personSlug],
    name,
    relationship,
    caption,
    content_type: image.type,
    size: file.size,
    submitted_at: submittedAt,
    html_url: htmlUrl,
  };

  async function gh(endpoint, method = "GET", body, raw = false) {
    const res = await fetch("https://api.github.com/repos/" + repo + endpoint, {
      method,
      headers: {
        Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "User-Agent": "ww2-winn-bio-photo",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const err = new Error("GitHub " + res.status);
      err.status = res.status;
      throw err;
    }
    return raw ? await res.text() : await res.json();
  }

  try {
    // Save the image and its metadata together in one commit, retrying concurrent updates.
    const blob = await gh("/git/blobs", "POST", { content: btoa(chunk(bytes)), encoding: "base64" });
    for (let attempt = 0; attempt < 4; attempt++) {
      const ref = await gh("/git/ref/heads/main");
      const head = ref.object.sha;
      const current = await gh("/git/commits/" + head);
      let previous = "";
      try {
        previous = await gh("/contents/" + metaPath + "?ref=" + head, "GET", null, true);
      } catch (err) {
        if (err.status !== 404) throw err;
      }
      if (previous && !previous.endsWith("\n")) previous += "\n";
      const tree = await gh("/git/trees", "POST", {
        base_tree: current.tree.sha,
        tree: [
          { path, mode: "100644", type: "blob", sha: blob.sha },
          { path: metaPath, mode: "100644", type: "blob", content: previous + JSON.stringify(metadata) + "\n" },
        ],
      });
      const commit = await gh("/git/commits", "POST", {
        message: "Add pending bio photo for " + personSlug,
        tree: tree.sha,
        parents: [head],
      });
      try {
        await gh("/git/refs/heads/main", "PATCH", { sha: commit.sha, force: false });
        return respond({
          ok: true,
          status: "pending",
          published: false,
          id,
          path,
          html_url: htmlUrl,
          metadata_url: "https://github.com/" + repo + "/blob/main/" + metaPath,
        });
      } catch (err) {
        // The update may have succeeded even if its response was lost.
        try {
          await gh("/contents/" + path + "?ref=main", "GET");
          return respond({
            ok: true, status: "pending", published: false, id, path, html_url: htmlUrl,
            metadata_url: "https://github.com/" + repo + "/blob/main/" + metaPath,
          });
        } catch (_) {}
        if (err.status !== 409 && err.status !== 422) throw err;
      }
    }
    throw new Error("Concurrent updates");
  } catch (err) {
    console.error("Bio photo upload failed:", err.message || err);
    return respond({ error: "Could not save your photo. Please try again later." }, 502);
  }
}
