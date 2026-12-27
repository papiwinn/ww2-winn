(function () {
  "use strict";
  var MAX = 5 * 1024 * 1024;
  var cfg = window.CORRECTIONS_CONFIG || {};

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (text) n.textContent = text;
    return n;
  }

  function detect(file) {
    return file.slice(0, 12).arrayBuffer().then(function (buf) {
      var b = new Uint8Array(buf);
      var s = String.fromCharCode.apply(null, b);
      if (b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
      if ([137,80,78,71,13,10,26,10].every(function (v, i) { return b[i] === v; })) return "image/png";
      if (s.slice(0, 6) === "GIF87a" || s.slice(0, 6) === "GIF89a") return "image/gif";
      if (s.slice(0, 4) === "RIFF" && s.slice(8, 12) === "WEBP") return "image/webp";
      return "";
    });
  }

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("Please choose a JPEG, PNG, GIF, or WebP photo.")); };
      img.src = url;
    });
  }

  // Keep supported photos as they are; convert larger phone photos or other
  // browser-readable formats (such as HEIC on Safari) to a smaller JPEG.
  async function prepare(file) {
    if (!file || !file.size) throw new Error("Please choose a photo.");
    var type = await detect(file);
    if (type && file.size <= MAX) {
      await loadImage(file);
      return file;
    }
    if (!type && (!file.type || file.type.indexOf("image/") !== 0) && !/\.(heic|heif)$/i.test(file.name))
      throw new Error("Please choose a JPEG, PNG, GIF, or WebP photo.");
    if (file.type === "image/svg+xml" || /\.svg$/i.test(file.name))
      throw new Error("Please choose a JPEG, PNG, GIF, or WebP photo.");
    var img;
    try { img = await loadImage(file); }
    catch (e) {
      throw new Error(file.size > MAX
        ? "That photo is larger than 5 MB. Please choose a smaller JPEG, PNG, GIF, or WebP photo."
        : "Please choose a JPEG, PNG, GIF, or WebP photo.");
    }
    var scale = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
    for (var i = 0; i < 5; i++) {
      var canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.88); });
      if (blob && blob.size <= MAX) return new File([blob], "photo.jpg", { type: "image/jpeg" });
      scale *= 0.7;
    }
    throw new Error("That photo is too large. Please choose a smaller file.");
  }

  async function readJson(res) {
    try { return await res.json(); } catch (e) { return null; }
  }

  document.querySelectorAll(".bio-photo-submit").forEach(function (mount, index) {
    var slug = mount.getAttribute("data-slug");
    var person = mount.getAttribute("data-name");
    var prefix = "bio-photo-" + index + "-";
    var details = el("details");
    var summary = el("summary", {}, "Have a photo of " + person + "?");
    details.appendChild(summary);
    details.appendChild(el("p", { class: "bps-review" }, "Photos are reviewed by William before being added to the page."));

    var form = el("form");
    var fieldset = el("fieldset");
    form.appendChild(fieldset);

    function addField(key, label, tag, attrs) {
      var wrap = el("div", { class: "bps-field" });
      var id = prefix + key;
      wrap.appendChild(el("label", { for: id }, label));
      var input = el(tag || "input", Object.assign({ id: id, name: key }, attrs || {}));
      wrap.appendChild(input);
      fieldset.appendChild(wrap);
      return { wrap: wrap, input: input };
    }

    var photo = addField("attachment", "Photo", "input", { type: "file", accept: "image/*", required: "", "aria-describedby": prefix + "help" });
    photo.wrap.appendChild(el("p", { id: prefix + "help", class: "bps-help" }, "JPEG, PNG, GIF, or WebP, up to 5 MB. Larger photos will be resized if your browser supports them."));
    var preview = el("img", { class: "bps-preview", alt: "Preview of the photo you selected", hidden: "" });
    photo.wrap.appendChild(preview);
    var previewUrl = null;

    var name = addField("name", "Your name", "input", { type: "text", required: "", maxlength: "120", autocomplete: "name" }).input;
    var relationship = addField("relationship", "Your relationship to " + person, "input", { type: "text", required: "", maxlength: "120", placeholder: "For example: daughter, grandson" }).input;
    var caption = addField("caption", "Caption / approximate year (optional)", "textarea", { rows: "3", maxlength: "1000", placeholder: "For example: At home after the war, around 1946" }).input;
    var email = addField("email", "Your email (optional, so William can follow up)", "input", { type: "email", maxlength: "254", autocomplete: "email", "aria-describedby": prefix + "privacy" }).input;
    fieldset.appendChild(el("p", { id: prefix + "privacy", class: "bps-help" }, "The photo, your name, relationship, and caption are stored in this site's public archive for review. Your email is sent only to William."));

    var honey = el("div", { class: "bps-honey", "aria-hidden": "true" });
    var honeyInput = el("input", { type: "text", name: "website", tabindex: "-1", autocomplete: "off" });
    honey.appendChild(honeyInput);
    fieldset.appendChild(honey);

    var submit = el("button", { type: "submit" }, "Send photo for review");
    fieldset.appendChild(submit);
    var status = el("p", { class: "bps-status", role: "status", "aria-live": "polite", tabindex: "-1" });
    var retry = el("button", { type: "button", class: "bps-retry", hidden: "" }, "Retry email notification");
    details.appendChild(form);
    details.appendChild(status);
    details.appendChild(retry);
    details.appendChild(el("noscript", {}, "Please enable JavaScript to send a photo."));
    mount.appendChild(details);

    function clearPreview() {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = null;
      preview.removeAttribute("src");
      preview.hidden = true;
    }
    function message(text, kind) {
      status.textContent = text;
      status.className = "bps-status" + (kind ? " bps-" + kind : "");
    }

    photo.input.addEventListener("change", function () {
      clearPreview();
      message("");
      var f = photo.input.files[0];
      if (f && /^image\/(jpeg|png|gif|webp)$/.test(f.type)) {
        previewUrl = URL.createObjectURL(f);
        preview.src = previewUrl;
        preview.hidden = false;
      }
    });

    var busy = false;
    var saved = false;
    var notification = null;

    async function notify() {
      retry.hidden = true;
      retry.disabled = true;
      try {
        var res = await fetch("https://formsubmit.co/ajax/" + encodeURIComponent(cfg.ownerEmail || "papiwinn@gmail.com"), {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(notification),
          keepalive: true
        });
        var data = await readJson(res);
        if (!res.ok || !data || !(data.success === true || data.success === "true"))
          throw new Error("Notification failed");
        message("Thank you! Your photo was sent to William for review.", "success");
      } catch (e) {
        message("Your photo was saved for William's review, but the email notification could not be sent. You can retry the notification without uploading the photo again.", "warning");
        retry.hidden = false;
      } finally {
        retry.disabled = false;
        status.focus();
      }
    }
    retry.addEventListener("click", function () {
      if (!retry.disabled) notify();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (busy || saved) return;
      if (!form.reportValidity()) return;
      if (!name.value.trim() || !relationship.value.trim()) {
        message("Please enter your name and your relationship to " + person + ".", "error");
        return;
      }
      busy = true;
      fieldset.disabled = true;
      submit.textContent = "Sending…";
      message("Sending your photo…");
      try {
        var file = await prepare(photo.input.files[0]);
        var endpoint = cfg.bioPhotoEndpoint;
        if (!endpoint) throw new Error("Photo submissions are not available right now. Please try again later.");

        // Confirm this is the pending-only service before sending any photo.
        var check = await fetch(endpoint, { headers: { Accept: "application/json" }, cache: "no-store" });
        var info = await readJson(check);
        if (!check.ok || !info || info.service !== "ww2-bio-photo" || info.pending_only !== true || !info.configured)
          throw new Error("Photo submissions are not available right now. Please try again later.");

        var fd = new FormData();
        fd.append("attachment", file, file.name);
        fd.append("person_slug", slug);
        fd.append("name", name.value.trim());
        fd.append("relationship", relationship.value.trim());
        fd.append("caption", caption.value.trim());
        if (honeyInput.value) fd.append("website", honeyInput.value);

        var res = await fetch(endpoint, { method: "POST", headers: { Accept: "application/json" }, body: fd });
        var result = await readJson(res);
        if (!res.ok) throw new Error((result && result.error) || "Could not upload your photo. Please try again.");
        if (!result || result.ok !== true || result.status !== "pending" ||
            typeof result.path !== "string" || result.path.indexOf("letters/post/pending/" + slug + "/") !== 0)
          throw new Error("Could not confirm your upload. Please try again later.");

        saved = true;
        notification = {
          _subject: "[ww2-winn] Photo for review: " + person,
          _template: "table",
          name: name.value.trim(),
          relationship: relationship.value.trim(),
          person_name: person,
          caption: caption.value.trim() || "(none)",
          bio_page: "https://ww2-winn.org/letters/post/" + slug,
          pending_photo: result.html_url,
          pending_submissions: result.metadata_url,
          submission_id: result.id,
          status: "Pending review — not added to the bio page"
        };
        if (email.value.trim()) {
          notification.email = email.value.trim();
          notification._replyto = email.value.trim();
        }
        form.reset();
        clearPreview();
        form.hidden = true;
        message("Photo saved. Notifying William…");
        await notify();
      } catch (e) {
        message(e instanceof TypeError ? "Could not connect. Please check your connection and try again." : (e.message || "Could not upload your photo. Please try again."), "error");
      } finally {
        busy = false;
        if (!saved) {
          fieldset.disabled = false;
          submit.textContent = "Send photo for review";
        }
      }
    });
  });
})();
