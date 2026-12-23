/**
 * Cloudflare Worker for willwinn (icy-dust-9cb5) AND the standalone WWII site ww2-winn.
 * Proposed update of papiwinn/willwinn photos/upload-worker.js — NOT deployed.
 *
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
 *   photoEndpoint / albumNotesEndpoint / genealogyPortraitEndpoint / genealogyVitalsEndpoint
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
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
